import type { RequestHandler } from "express";
import { config } from "../config";
import { blockSettlement, transactionSettlement, type SettlementInputs } from "../db/association";
import { getDeploymentContext } from "../db/deployment";
import type { SearchHit } from "../db/search";
import { getCodec } from "../decode/codec";
import { decodeTransaction, decodeTransactionSafe } from "../decode/transaction";
import { canonicalHash, isHash28, isHash32, toBytes, toHex } from "../utils";
import { cached } from "../server/cache";
import { parsePageParam, parsePageQuery } from "../server/validate";
import { blockEvents, depositRow, forcedRow, withdrawalRow } from "./bridge";
import type { Chain, ChainBlock } from "./chain";
import { publicContext } from "./context";
import { UpstreamError, type HeadLevel, type NodeBlockDetail } from "./nodeClient";

/**
 * Blocks, transactions, search and network figures from a Midgard node's
 * public HTTP API.
 */

const iso = (ms: number): string => new Date(ms).toISOString();

/** The settlement status the explorer shows for each of the node's levels. */
const SETTLEMENT: Record<HeadLevel, string> = {
  soft: "pending_submission",
  landed: "observed_waiting_stability",
  safe: "waiting_to_merge",
  merged: "merged",
  final: "finalized",
};

const statusAt = (chain: Chain, position: number): string => SETTLEMENT[chain.level(position)];

/** Where a block stands, in the shape of the operator's journal. */
const finalizationOf = (block: ChainBlock, status: string, cardanoTxHash: string | null) => ({
  status,
  submitted_tx_hash: cardanoTxHash,
  blockEndTime: iso(block.end),
  createdAt: null,
  updatedAt: null,
  observedConfirmedAt: null,
});

/** The Cardano transaction that committed a block, as the node reports it. */
const settlementInputs = (status: string, cardanoTxHash: string): SettlementInputs => ({
  source: "midgard_node",
  nodeHash: cardanoTxHash,
  nodeStatus: status,
  journalStatus: status,
  nodeObservedAt: null,
  nodeFreshness: "live",
});

const blockRow = (chain: Chain, position: number) => {
  const block = chain.blocks[position]!;
  return {
    // The node does not know a block's number.
    height: null,
    header_hash: block.headerHash,
    block_start_time: iso(block.start),
    block_end_time: iso(block.end),
    time_stamp_tz: iso(block.end),
    tx_count: block.txs,
    header_l2_transaction_count: block.txs,
    header_deposit_count: block.deposits,
    header_withdrawal_count: block.withdrawals,
    header_forced_transaction_count: block.forced,
    materialized_l2_transaction_count: block.txs,
    payload_retained_locally: true,
    finalization_status: statusAt(chain, position),
  };
};

/** Rows `skip` to `skip + count` of the blocks, newest first. */
const newestBlocks = (chain: Chain, skip: number, count: number) => {
  const rows = [];
  for (let at = chain.blocks.length - 1 - skip; at >= 0 && rows.length < count; at -= 1) rows.push(blockRow(chain, at));
  return rows;
};

export const getPublicBlocksPage: RequestHandler = async (req, res) => {
  const limit = config.BLOCKS_PER_PAGE;
  const page = parsePageParam(req.params.page, limit);
  if (!page.ok) return res.status(400).json({ error: page.error });
  const chain = await publicContext().chain.current();
  const skip = (page.value - 1) * limit;
  const total = chain.blocks.length;
  return res.json({ rows: newestBlocks(chain, skip, limit), hasNextPage: skip + limit < total, total, limit, page: page.value });
};

export const getPublicRecentBlocks: RequestHandler = async (_req, res) => {
  const chain = await publicContext().chain.current();
  return res.json({ rows: newestBlocks(chain, 0, config.RECENT_BLOCKS_LIMIT).map((row) => ({ ...row, tx_id: null })) });
};

export const getPublicTotalBlocks: RequestHandler = async (_req, res) => {
  return res.json({ total: (await publicContext().chain.current()).blocks.length });
};

/** Transactions a block page lists at once. */
const BLOCK_TXS = 25;

type RootKey = "utxosRoot" | "depositsRoot" | "withdrawalsRoot" | "forcedTransactionsRoot";

/** What the node says of one block beyond the chain's own summary. */
const blockDetail = (headerHash: string): Promise<NodeBlockDetail> =>
  publicContext().recent.get(`block:${headerHash}`, () => publicContext().node.block(headerHash));

/** The order on Cardano that forced a transaction into its block, if one did. */
const forcedOrder = async (block: ChainBlock, txId: string) => {
  if (block.forced === 0) return null;
  const order = (await blockEvents(block)).forced.find((row) => row.txId === txId);
  return order === undefined ? null : forcedRow(order);
};

export const getPublicBlock: RequestHandler = async (req, res) => {
  const raw = req.query.header_hash;
  if (typeof raw !== "string" || raw.length === 0) return res.status(400).json({ error: "Missing header_hash query param." });
  if (!isHash28(raw)) return res.status(400).json({ error: "Invalid header_hash." });
  const page = parsePageQuery(req.query.page, BLOCK_TXS);
  if (!page.ok) return res.status(400).json({ error: page.error });

  const { chain, transactions } = publicContext();
  await chain.current();
  const headerHash = canonicalHash(raw);
  const position = chain.position(headerHash);
  if (position === undefined) return res.status(404).json({ error: "Block not found." });
  const block = chain.blocks[position]!;
  const pages = Math.max(1, Math.ceil(block.txs / BLOCK_TXS));
  if (page.value > pages) return res.status(404).json({ error: "This block has no such page." });

  const status = statusAt(chain, position);
  const skip = (page.value - 1) * BLOCK_TXS;
  const parent = chain.blocks[position - 1];
  const [detail, before, bodies, events, midgard] = await Promise.all([
    blockDetail(headerHash),
    parent === undefined ? null : blockDetail(parent.headerHash),
    transactions.bodiesIn(block, skip, Math.min(block.txs, skip + BLOCK_TXS)),
    blockEvents(block),
    getDeploymentContext(),
  ]);

  const { payload_retained_locally, ...header } = blockRow(chain, position);
  const root = (key: RootKey) => {
    const [base, expected] = [before?.[key] ?? null, detail[key]];
    return { base, expected, changed: base === null ? null : base !== expected };
  };
  const unknownRoot = { base: null, expected: null, changed: null };
  const neighbour = (at: number) => {
    const other = chain.blocks[at];
    return other === undefined ? null : { height: null, header_hash: other.headerHash };
  };
  const { cardanoTxHash } = detail;
  return res.json({
    midgard,
    ...(cardanoTxHash === null
      ? {}
      : { cardano: blockSettlement(identityOf(midgard), headerHash, settlementInputs(status, cardanoTxHash)) }),
    header: { ...header, payload_retained_locally },
    rows: await Promise.all(
      bodies.map(async ({ txId, tx }) => {
        const decoded = tx === null ? PRUNED : await decodeTransactionSafe(toBytes(tx));
        return {
          height: null,
          header_hash: headerHash,
          tx_id: txId,
          time_stamp_tz: header.time_stamp_tz,
          transaction: decoded.transaction,
          decodeError: decoded.error,
        };
      }),
    ),
    da: null,
    finalization: finalizationOf(block, status, cardanoTxHash),
    commitments: {
      utxos: root("utxosRoot"),
      transactions: unknownRoot,
      deposits: root("depositsRoot"),
      withdrawals: root("withdrawalsRoot"),
      forced_transactions: root("forcedTransactionsRoot"),
      transition_trace: unknownRoot,
      event_to_step: unknownRoot,
    },
    neighbours: { prev: neighbour(position - 1), next: neighbour(position + 1) },
    records: {
      deposits: events.deposits.map(depositRow),
      withdrawals: await Promise.all(events.withdrawals.map(withdrawalRow)),
      forced_transactions: events.forced.map(forcedRow),
    },
    transactionsPage: { page: page.value, pages, records: block.txs },
  });
};

/** The outputs among `outrefs` that are unspent now, by the ledger's key. */
const unspentOutputs = async (outrefs: Uint8Array[]) => {
  const codec = await getCodec();
  const refs = outrefs.map((outref) => {
    const { txId, outputIndex } = codec.decodeMidgardSpendInputItem(outref);
    return `${toHex(txId)}#${outputIndex}`;
  });
  const reads = [];
  for (let at = 0; at < refs.length; at += 100) reads.push(publicContext().node.unspent(refs.slice(at, at + 100)));
  return new Map(
    (await Promise.all(reads)).flat().map(({ outref, outputCbor }) => {
      const output = toBytes(outputCbor);
      return [outref, { address: codec.encodeMidgardAddressText(codec.decodeMidgardTxOutput(output).address), output }];
    }),
  );
};

/** The decoder asks one output at a time only for what the bulk read above was
 * not asked about, which is nothing. */
const NOT_ASKED = async () => null;

const PRUNED = { transaction: null, error: "The node no longer keeps this transaction's contents." };

const identityOf = (midgard: Awaited<ReturnType<typeof getDeploymentContext>>) => ({
  deploymentId: midgard.deploymentId,
  network: midgard.network,
  l2ObservedAsOf: midgard.freshness.observedAsOf,
});

export const getPublicTransaction: RequestHandler = async (req, res) => {
  const raw = req.query.tx_hash;
  if (typeof raw !== "string" || raw.length === 0) return res.status(400).json({ error: "Missing tx_hash query param." });
  if (!isHash32(raw)) return res.status(400).json({ error: "Invalid tx_hash." });
  const txId = canonicalHash(raw);
  const { chain, node, transactions } = publicContext();
  await chain.current();
  const [found, midgard] = await Promise.all([transactions.find(txId, chain), getDeploymentContext()]);

  if (found === null) {
    const status = await node.txStatus(txId);
    if (status === null) return res.status(404).json({ error: "Transaction not found." });
    // A block names a forced transaction it rejected without applying it.
    const judgedAt = chain.position(status.headerHash);
    return res.json({
      midgard,
      txId,
      status: status.status,
      admission: null,
      inclusion: null,
      finalization: null,
      transaction: null,
      ...(status.status === "rejected"
        ? {
            forced: judgedAt === undefined ? null : await forcedOrder(chain.blocks[judgedAt]!, txId),
            rejection: {
              reasonCode: status.reasonCode ?? null,
              reasonDetail: status.reasonDetail ?? null,
              rejectedAt: null,
            },
          }
        : {}),
    });
  }

  const position = chain.position(found.headerHash);
  const block = position === undefined ? undefined : chain.blocks[position]!;
  const status = position === undefined ? SETTLEMENT.soft : statusAt(chain, position);
  const [decoded, detail, forced] = await Promise.all([
    found.tx === null
      ? null
      : decodeTransaction(toBytes(found.tx), NOT_ASKED, {
          includeCbor: true,
          bulkLookup: unspentOutputs,
          ...transactions.creators,
        }).then(
          (view) => ({ view, error: null }),
          (error: unknown) => {
            if (error instanceof UpstreamError) throw error;
            return { view: null, error: error instanceof Error ? error.message : String(error) };
          },
        ),
    block === undefined ? null : blockDetail(block.headerHash),
    block === undefined ? null : forcedOrder(block, txId),
  ]);
  const cardanoTxHash = detail?.cardanoTxHash ?? null;
  const envelope = {
    midgard,
    ...(block === undefined || cardanoTxHash === null
      ? {}
      : { cardano: transactionSettlement(identityOf(midgard), txId, block.headerHash, settlementInputs(status, cardanoTxHash)) }),
    txId,
    status: block === undefined ? "accepted" : "committed",
    admission: null,
    inclusion:
      block === undefined ? null : { height: null, header_hash: block.headerHash, time_stamp_tz: iso(block.end) },
    finalization: block === undefined ? null : finalizationOf(block, status, cardanoTxHash),
    forced,
  };
  if (decoded === null || decoded.view === null) {
    return res.json({
      ...envelope,
      transaction: null,
      decodeError: { code: decoded === null ? "pruned" : "undecodable", detail: decoded?.error ?? PRUNED.error },
    });
  }
  return res.json({ ...envelope, transaction: { ...decoded.view, timestamp: block === undefined ? null : iso(block.end) } });
};

/** Where a transaction is: in the block at a position, or in none yet. */
export const placeOf = (chain: Chain, at: number | null) => ({
  height: null,
  header_hash: at === null ? null : chain.blocks[at]!.headerHash,
  time_stamp_tz: at === null ? null : iso(chain.blocks[at]!.end),
  status: at === null ? "accepted" : "committed",
  finalization_status: at === null ? null : statusAt(chain, at),
});

/** Rows `skip` to `skip + count` of all transactions, newest first: those an
 * operator accepted that no block carries yet, then the blocks' own. */
const newestTransactions = async (chain: Chain, skip: number, count: number) => {
  const waiting = chain.pending.slice(skip, skip + count).map(({ txId, tx }) => ({ txId, tx, at: null as number | null }));
  const spans = chain.spans("txsThrough", Math.max(0, skip - chain.pending.length), count - waiting.length);
  const carried = await Promise.all(
    spans.map(async ({ block, from, to }) => {
      const at = chain.position(block.headerHash) ?? null;
      // A block lists its transactions oldest first.
      const bodies = await publicContext().transactions.bodiesIn(block, block.txs - to, block.txs - from);
      return bodies.reverse().map((body) => ({ ...body, at }));
    }),
  );
  return [...waiting, ...carried.flat()].map(({ txId, tx, at }) => ({ tx, row: { tx_id: txId, ...placeOf(chain, at) } }));
};

export const getPublicTransactionsPage: RequestHandler = async (req, res) => {
  const limit = config.TRANSACTIONS_PER_PAGE;
  const page = parsePageParam(req.params.page, limit);
  if (!page.ok) return res.status(400).json({ error: page.error });
  const chain = await publicContext().chain.current();
  const skip = (page.value - 1) * limit;
  const total = chain.pending.length + (chain.tip?.txsThrough ?? 0);
  const rows = await Promise.all(
    (await newestTransactions(chain, skip, limit)).map(async ({ row, tx }) => {
      const decoded = tx === null ? PRUNED : await decodeTransactionSafe(toBytes(tx));
      return { ...row, transaction: decoded.transaction, decodeError: decoded.error };
    }),
  );
  return res.json({ rows, hasNextPage: skip + limit < total, total, limit, page: page.value });
};

export const getPublicRecentTransactions: RequestHandler = async (_req, res) => {
  const chain = await publicContext().chain.current();
  return res.json({ rows: (await newestTransactions(chain, 0, config.RECENT_TRANSACTIONS_LIMIT)).map(({ row }) => row) });
};

export const getPublicTotalTransactions: RequestHandler = async (_req, res) => {
  return res.json({ total: (await publicContext().chain.current()).tip?.txsThrough ?? 0 });
};

/** A complete identifier only: the node has no prefix lookup. */
export const getPublicSearch: RequestHandler = async (req, res) => {
  if (typeof req.query.q !== "string") return res.status(400).json({ error: "Missing q query param." });
  const q = req.query.q.trim().toLowerCase();
  return res.json({ hits: await search(q), minPrefix: 56, tooShort: false });
};

async function search(q: string): Promise<SearchHit[]> {
  const { chain, node, transactions } = publicContext();
  if (/^addr(?:_test)?1[0-9a-z]+$/.test(q)) return [{ kind: "address", address: q }];
  if (isHash28(q)) {
    return (await chain.current()).position(q) === undefined ? [] : [{ kind: "block", headerHash: q, height: null }];
  }
  if (!isHash32(q)) return [];
  const found = await transactions.find(q, await chain.current());
  if (found !== null) return [{ kind: "transaction", txId: q, height: null, headerHash: found.headerHash }];
  // Not a transaction here, so it may be the Cardano one that asked for a
  // deposit or a withdrawal, or one the operator refused.
  const by = { cardano_tx_hash: q };
  const [deposit, withdrawal, status] = await Promise.all([node.event("deposit", by), node.event("withdrawal", by), node.txStatus(q)]);
  return [
    ...(deposit === null ? [] : [{ kind: "deposit" as const, eventId: deposit.eventId, txHash: q }]),
    ...(withdrawal === null ? [] : [{ kind: "withdrawal" as const, eventId: withdrawal.eventId, txHash: q }]),
    ...(status === null ? [] : [{ kind: "transaction" as const, txId: q, height: null, headerHash: null }]),
  ];
}

const HOUR_MS = 3_600_000;
const WINDOW_HOURS = 24;

const percentile = (sorted: number[], p: number): number | null => {
  if (sorted.length === 0) return null;
  const at = (sorted.length - 1) * p;
  const below = sorted[Math.floor(at)]!;
  return below + (sorted[Math.ceil(at)]! - below) * (at % 1);
};

/** The last day of blocks, from their summaries. */
export const getPublicMetrics: RequestHandler = async (_req, res) => {
  const chain = await publicContext().chain.current();
  const end = Date.now();
  const start = end - WINDOW_HOURS * HOUR_MS;
  const firstHour = Math.floor(start / HOUR_MS);
  const series = Array.from({ length: WINDOW_HOURS + 1 }, (_, i) => ({
    hour: iso((firstHour + i) * HOUR_MS),
    blocks: 0,
    transactions: 0,
  }));
  const gaps: number[] = [];
  let transactions = 0;
  let blocks = 0;
  for (let at = chain.blocks.length - 1; at >= 0 && chain.blocks[at]!.end >= start; at -= 1) {
    const block = chain.blocks[at]!;
    const before = chain.blocks[at - 1];
    if (before !== undefined && before.end >= start) gaps.push((block.end - before.end) / 1_000);
    const bucket = series[Math.floor(block.end / HOUR_MS) - firstHour];
    if (bucket !== undefined) {
      bucket.blocks += 1;
      bucket.transactions += block.txs;
    }
    blocks += 1;
    transactions += block.txs;
  }
  gaps.sort((a, b) => a - b);
  const first = chain.blocks[0];
  const tip = chain.tip;
  const source = "mg-node";
  return res.json({
    window: {
      hours: WINDOW_HOURS,
      start: iso(start),
      end: iso(end),
      observedFrom: first === undefined ? null : iso(first.start),
      partial: first === undefined || first.start > start,
    },
    tip: {
      headerHash: tip?.headerHash ?? null,
      height: null,
      at: tip === undefined ? null : iso(tip.end),
      ageSeconds: tip === undefined ? null : Math.max(0, Math.round((end - tip.end) / 1_000)),
      source,
    },
    throughput: {
      transactions,
      blocks,
      transactionsPerBlock: blocks === 0 ? null : transactions / blocks,
      blockIntervalSeconds: { p50: percentile(gaps, 0.5), p95: percentile(gaps, 0.95), sampleCount: gaps.length },
      source,
    },
    admission: null,
    finality: null,
    waiting: {
      transactions: chain.pending.length,
      transactionsCapped: chain.pendingCapped,
      deposits: null,
      withdrawals: null,
      forcedTransactions: null,
      since: null,
      source,
    },
    statusBreakdown: null,
    series,
  });
};

/** Fixed for a deployment, but for the fees, which an operator may change. */
const protocolInfo = cached("public:protocol-info", 10 * 60_000, () => publicContext().node.protocolInfo());

/** How far the chain has come, and whether the node is keeping up. */
export const getPublicNetwork: RequestHandler = async (_req, res) => {
  const { chain, node } = publicContext();
  await chain.current();
  // This page is where a viewer looks when the node does not answer.
  const [sync, info] = await Promise.all([node.syncStatus().catch(() => null), protocolInfo()]);
  const levels = (["landed", "safe", "merged", "final"] as const).flatMap((level) => {
    const at = chain.newest(level);
    return at < 0 ? [] : [{ status: SETTLEMENT[level], header_hash: chain.blocks[at]!.headerHash }];
  });
  return res.json({
    network: info.network,
    observedAt: iso(chain.readAt),
    node: {
      ready: sync?.status === "ready" && !chain.stale,
      reasons: sync?.reasons ?? [],
      live: sync?.softHead?.current ?? null,
    },
    blocks: chain.blocks.length,
    transactions: chain.tip?.txsThrough ?? 0,
    pendingTransactions: chain.pending.length,
    deposits: chain.tip?.depositsThrough ?? 0,
    withdrawals: chain.tip?.withdrawalsThrough ?? 0,
    forcedTransactions: chain.tip?.forcedThrough ?? 0,
    levels,
    protocol: { ...info.protocolFeeParameters, ...info.timing },
  });
};
