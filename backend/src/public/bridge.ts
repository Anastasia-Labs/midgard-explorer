import type { RequestHandler } from "express";
import { getCodec } from "../decode/codec";
import type { ValueView } from "../decode/types";
import { publicContext } from "./context";
import type { ChainBlock } from "./chain";
import { MAX_WALK_ROWS, walk, type NodeDeposit, type NodeForcedTransaction, type NodeWithdrawal } from "./nodeClient";
import { parseOptionalHexQuery, parsePageParam } from "../server/validate";

/** Deposits, withdrawals and forced transactions as the API's rows. */

const LIMIT = 25;
const POLICY_HEX = 56;

/** The node's `{lovelace, <policy><name>}` amounts as a value. */
const valueOf = (amounts: Record<string, string>): ValueView => {
  const { lovelace = "0", ...tokens } = amounts;
  const assets: ValueView["assets"] = {};
  for (const [unit, quantity] of Object.entries(tokens)) {
    (assets[unit.slice(0, POLICY_HEX)] ??= {})[unit.slice(POLICY_HEX)] = BigInt(quantity);
  }
  return { lovelace: BigInt(lovelace), assets };
};

export const depositRow = (event: NodeDeposit) => ({
  event_id: event.eventId,
  deposit_l1_tx_hash: event.cardanoTxHash,
  ledger_address: event.owner,
  status: event.status,
  inclusion_time: event.inclusionTime,
  projected_header_hash: event.headerHash,
  value: event.assets === null ? null : valueOf(event.assets),
});

export const withdrawalRow = async (event: NodeWithdrawal) => {
  const [txId, index] = event.l2OutRef?.split("#") ?? [];
  return {
    event_id: event.eventId,
    withdrawal_l1_tx_hash: event.cardanoTxHash,
    withdrawal_l1_output_index: null,
    l2_outref:
      txId === undefined
        ? null
        : (await getCodec())
            .encodeMidgardSpendInputItem({ txId: Buffer.from(txId, "hex"), outputIndex: Number(index) })
            .toString("hex"),
    l2_value: event.assets === null ? null : valueOf(event.assets),
    l2_value_raw: null,
    l2_value_decode_error: null,
    l1_address: null,
    l1_address_bech32: event.l1Address,
    l1_address_decode_error: null,
    validity: event.validity,
    status: event.status,
    inclusion_time: event.inclusionTime,
    projected_header_hash: event.headerHash,
  };
};

export const forcedRow = (row: NodeForcedTransaction) => ({
  tx_order_id: row.orderId,
  tx_order_l1_tx_hash: row.cardanoTxHash,
  tx_order_l1_output_index: null,
  tx_id: row.txId,
  operator_validity: row.verdict === "applied" ? "ForcedTxValid" : "ForcedTxInvalid",
  operator_verdict_reason: row.reason,
  status: row.headLevel === "merged" || row.headLevel === "final" ? "finalized" : "projected",
  inclusion_time: row.blockTime,
  projected_header_hash: row.headerHash,
});

/** Records of one kind a block page lists. The header states the full count. */
const BLOCK_EVENTS_SHOWN = 500;

/** The forced transactions at positions `from` to `to` of a block. */
export const forcedIn = async (block: ChainBlock, from: number, to: number): Promise<NodeForcedTransaction[]> => {
  const { node } = publicContext();
  const { rows } = await walk(
    "forcedTransactions",
    (page) => node.forcedTransactions({ ...page, header_hash: block.headerHash }),
    to,
  );
  return rows.slice(from, to);
};

/** What a block carries besides transactions, read only where it says it does. */
export const blockEvents = (block: ChainBlock) =>
  publicContext().recent.get(`events:${block.headerHash}`, () => readBlockEvents(block));

const readBlockEvents = async (block: ChainBlock) => {
  const { node } = publicContext();
  const header_hash = block.headerHash;
  const [deposits, withdrawals, forced] = await Promise.all([
    block.deposits === 0
      ? []
      : walk("deposits", (page) => node.deposits({ ...page, header_hash }), BLOCK_EVENTS_SHOWN).then((w) => w.rows),
    block.withdrawals === 0
      ? []
      : walk("withdrawals", (page) => node.withdrawals({ ...page, header_hash }), BLOCK_EVENTS_SHOWN).then((w) => w.rows),
    block.forced === 0 ? [] : forcedIn(block, 0, BLOCK_EVENTS_SHOWN),
  ]);
  return { deposits, withdrawals, forced };
};

/** A numbered page of deposits or withdrawals, or the one record `id` names. */
const eventPage =
  <Event extends { eventId: string }>(
    kind: "deposit" | "withdrawal",
    list: (page: { limit: number; cursor?: string | null; header_hash?: string }) => Promise<{ rows: Event[]; nextCursor: string | null }>,
    row: (event: Event) => unknown,
  ): RequestHandler =>
  async (req, res) => {
    const page = parsePageParam(req.params.page, LIMIT);
    if (!page.ok) return res.status(400).json({ error: page.error });
    if (page.value * LIMIT > MAX_WALK_ROWS) return res.status(400).json({ error: "This list does not page that far back." });
    const id = parseOptionalHexQuery(req.query.id);
    if (!id.ok) return res.status(400).json({ error: id.error });

    if (id.value !== undefined) {
      const detail = await publicContext().node.event(kind, { event_id: id.value });
      const header_hash = detail?.headerHash ?? detail?.projectedHeaderHash ?? undefined;
      // Its block lists it, or while it waits for one it is among the newest.
      const found =
        detail === null
          ? undefined
          : (await walk("rows", (at) => list({ ...at, header_hash }), header_hash ? BLOCK_EVENTS_SHOWN : 1)).rows.find(
              (event) => event.eventId === id.value,
            );
      const rows = found === undefined ? [] : [await row(found)];
      return res.json({ rows, hasNextPage: false, total: rows.length, limit: LIMIT, page: 1 });
    }

    const end = page.value * LIMIT;
    const { rows, ended } = await walk("rows", list, end + 1);
    return res.json({
      rows: await Promise.all(rows.slice(end - LIMIT, end).map(row)),
      hasNextPage: rows.length > end && end < MAX_WALK_ROWS,
      total: ended ? rows.length : null,
      limit: LIMIT,
      page: page.value,
    });
  };

export const getPublicDeposits = eventPage(
  "deposit",
  async (page) => {
    const { deposits: rows, nextCursor } = await publicContext().node.deposits(page);
    return { rows, nextCursor };
  },
  depositRow,
);

export const getPublicWithdrawals = eventPage(
  "withdrawal",
  async (page) => {
    const { withdrawals: rows, nextCursor } = await publicContext().node.withdrawals(page);
    return { rows, nextCursor };
  },
  withdrawalRow,
);

/** Forced transactions are only ever in blocks, whose counts place each page. */
export const getPublicForcedTransactions: RequestHandler = async (req, res) => {
  const page = parsePageParam(req.params.page, LIMIT);
  if (!page.ok) return res.status(400).json({ error: page.error });
  if (req.query.id !== undefined) return res.status(400).json({ error: "This source has no lookup of one order." });
  const chain = await publicContext().chain.current();
  const total = chain.tip?.forcedThrough ?? 0;
  const skip = (page.value - 1) * LIMIT;
  const rows = await Promise.all(
    chain.spans("forcedThrough", skip, LIMIT).map(({ block, from, to }) => forcedIn(block, from, to)),
  );
  return res.json({
    rows: rows.flat().map(forcedRow),
    hasNextPage: skip + LIMIT < total,
    total,
    limit: LIMIT,
    page: page.value,
  });
};
