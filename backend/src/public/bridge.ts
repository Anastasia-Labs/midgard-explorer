import type { RequestHandler } from "express";
import { getCodec } from "../decode/codec";
import type { ValueView } from "../decode/types";
import { publicContext } from "./context";
import type { ChainBlock } from "./chain";
import {
  MAX_WALK_ROWS,
  UpstreamError,
  walk,
  type NodeDeposit,
  type NodeEvent,
  type NodeEventDetail,
  type NodeForcedTransaction,
  type NodeWithdrawal,
} from "./nodeClient";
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
const forcedIn = async (block: ChainBlock, from: number, to: number): Promise<NodeForcedTransaction[]> => {
  const { node } = publicContext();
  const { rows } = await walk(
    "forcedTransactions",
    (page) => node.forcedTransactions({ ...page, header_hash: block.headerHash }),
    to,
  );
  return rows.slice(from, to);
};

/** The order on Cardano that forced a transaction into its block, if one did. */
export const forcedOrder = async (block: ChainBlock, txId: string) => {
  if (block.forced === 0) return null;
  const { node } = publicContext();
  const isIt = (row: NodeForcedTransaction) => row.txId === txId;
  const { rows } = await walk(
    "forcedTransactions",
    (page) => node.forcedTransactions({ ...page, header_hash: block.headerHash }),
    block.forced,
    isIt,
  );
  const order = rows.find(isIt);
  return order === undefined ? null : forcedRow(order);
};

/** What a block carries besides transactions, read only where it says it does. */
export const blockEvents = async (block: ChainBlock) => {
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

type ListPage<Event> = (page: {
  limit: number;
  cursor: string | null;
  header_hash?: string;
}) => Promise<{ rows: Event[]; nextCursor: string | null }>;

const listDeposits: ListPage<NodeDeposit> = async (page) => {
  const { deposits: rows, nextCursor } = await publicContext().node.deposits(page);
  return { rows, nextCursor };
};

const listWithdrawals: ListPage<NodeWithdrawal> = async (page) => {
  const { withdrawals: rows, nextCursor } = await publicContext().node.withdrawals(page);
  return { rows, nextCursor };
};

/** An event as its list has it. The lookup that named it gives no owner and no
 * amount, so one deeper than a walk goes is shown without them. */
const listed = async <Event extends NodeEvent>(detail: NodeEventDetail, list: ListPage<Event>): Promise<Event | NodeWithdrawal> => {
  const headerHash = detail.headerHash ?? detail.projectedHeaderHash ?? null;
  const isIt = (event: Event) => event.eventId === detail.eventId;
  const { rows } = await walk("rows", (at) => list({ ...at, header_hash: headerHash ?? undefined }), MAX_WALK_ROWS, isIt);
  const unlisted = { blockTime: null, owner: null, assets: null, l2OutRef: null, l1Address: null };
  return rows.find(isIt) ?? { ...unlisted, ...detail, headerHash, validity: detail.validity ?? null };
};

/** The ids of the deposits or withdrawals one Cardano transaction asked for. */
export const eventsOf = async (kind: "deposit" | "withdrawal", cardanoTxHash: string): Promise<string[]> => {
  try {
    const event = await publicContext().node.event(kind, { cardano_tx_hash: cardanoTxHash });
    return event === null ? [] : [event.eventId];
  } catch (error) {
    if (!(error instanceof UpstreamError) || error.status !== 409) throw error;
    // It asked for several, and only the list names each.
    const { rows } = await walk<"rows", NodeEvent>("rows", kind === "deposit" ? listDeposits : listWithdrawals, MAX_WALK_ROWS);
    const ids = rows.filter((row) => row.cardanoTxHash === cardanoTxHash).map((row) => row.eventId);
    if (ids.length === 0) throw error;
    return ids;
  }
};

/** A numbered page of deposits or withdrawals, or the one record `id` names. */
const eventPage =
  <Event extends NodeEvent>(
    kind: "deposit" | "withdrawal",
    list: ListPage<Event>,
    row: (event: Event | NodeWithdrawal) => unknown,
  ): RequestHandler =>
  async (req, res) => {
    const page = parsePageParam(req.params.page, LIMIT);
    if (!page.ok) return res.status(400).json({ error: page.error });
    if (page.value * LIMIT > MAX_WALK_ROWS) return res.status(400).json({ error: "This list does not page that far back." });
    const id = parseOptionalHexQuery(req.query.id);
    if (!id.ok) return res.status(400).json({ error: id.error });

    if (id.value !== undefined) {
      const detail = await publicContext().node.event(kind, { event_id: id.value });
      const rows = detail === null ? [] : [await row(await listed(detail, list))];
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

export const getPublicDeposits = eventPage("deposit", listDeposits, depositRow);

export const getPublicWithdrawals = eventPage("withdrawal", listWithdrawals, withdrawalRow);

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
