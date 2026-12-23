// Generated from backend/contracts by `pnpm contracts:write` in backend/. Edit the source, not this copy.
import { Schema } from "effect";
import { BlockSettlement, DeploymentContext } from "./association";
import { DepositRow, ForcedTxRow, WithdrawalRow } from "./bridge";
import { HexString, IsoTimestamp, paged } from "./primitives";
import { TransactionView } from "./transaction-view";

export const BlockTxRow = Schema.Struct({
  height: Schema.NullOr(Schema.Number),
  header_hash: HexString,
  tx_id: HexString,
  time_stamp_tz: IsoTimestamp,
  transaction: Schema.NullOr(TransactionView),
  decodeError: Schema.NullOr(Schema.String),
});
export type BlockTxRow = Schema.Schema.Type<typeof BlockTxRow>;

/** Data-availability payload committed with the block. */
export const BlockDa = Schema.Struct({
  utxos_root: Schema.String,
  transactions_root: Schema.String,
  deposits_root: Schema.String,
  withdrawals_root: Schema.String,
  forced_transactions_root: Schema.String,
  transition_trace_root: Schema.String,
  event_to_step_root: Schema.String,
  l2_transaction_count: Schema.Number,
  deposit_count: Schema.Number,
  withdrawal_count: Schema.Number,
  forced_transaction_count: Schema.Number,
  total_event_count: Schema.Number,
  transition_step_count: Schema.Number,
  block_start_time: IsoTimestamp,
  block_end_time: IsoTimestamp,
});
export type BlockDa = Schema.Schema.Type<typeof BlockDa>;

export const BlockHeader = Schema.Struct({
  header_hash: HexString,
  height: Schema.NullOr(Schema.Number),
  block_start_time: Schema.NullOr(IsoTimestamp),
  block_end_time: IsoTimestamp,
  header_l2_transaction_count: Schema.NullOr(Schema.Number),
  header_deposit_count: Schema.NullOr(Schema.Number),
  header_withdrawal_count: Schema.NullOr(Schema.Number),
  header_forced_transaction_count: Schema.NullOr(Schema.Number),
  materialized_l2_transaction_count: Schema.Number,
  payload_retained_locally: Schema.Boolean,
});
export type BlockHeader = Schema.Schema.Type<typeof BlockHeader>;

export const BlockEventMember = Schema.Struct({
  member_id: HexString,
  ordinal: Schema.Number,
  source_time_stamp_tz: IsoTimestamp,
});
export type BlockEventMember = Schema.Schema.Type<typeof BlockEventMember>;

export const BlockEvents = Schema.Struct({
  deposits: Schema.Array(BlockEventMember),
  withdrawals: Schema.Array(BlockEventMember),
  forced_transactions: Schema.Array(BlockEventMember),
});
export type BlockEvents = Schema.Schema.Type<typeof BlockEvents>;

/** The bridge records a block carries, as the public source lists them: at most
 * 500 of each, against the header's full counts. */
export const BlockRecords = Schema.Struct({
  deposits: Schema.Array(DepositRow),
  withdrawals: Schema.Array(WithdrawalRow),
  forced_transactions: Schema.Array(ForcedTxRow),
});
export type BlockRecords = Schema.Schema.Type<typeof BlockRecords>;

/** L1 settlement state; `submitted_tx_hash` is the Cardano anchoring transaction. */
export const BlockFinalization = Schema.Struct({
  status: Schema.String,
  submitted_tx_hash: Schema.NullOr(HexString),
  blockEndTime: IsoTimestamp,
  /** The operator's journal times. Null from the public source, which has no
   * journal: it reports how far the block has come and not when. */
  createdAt: Schema.NullOr(IsoTimestamp),
  updatedAt: Schema.NullOr(IsoTimestamp),
  observedConfirmedAt: Schema.NullOr(IsoTimestamp),
});
export type BlockFinalization = Schema.Schema.Type<typeof BlockFinalization>;

/** One Merkle root as the header this block builds on recorded it (`base`) and
 * as this block's header commits to it (`expected`). A root is a commitment,
 * not a proof. `changed` is true when the two differ, false when they are
 * equal, and null when either side is not reported. */
export const RootPair = Schema.Struct({
  base: Schema.NullOr(Schema.String),
  expected: Schema.NullOr(Schema.String),
  changed: Schema.NullOr(Schema.Boolean),
});
export type RootPair = Schema.Schema.Type<typeof RootPair>;

/** The block's commitment set from its finalization journal row. The node
 * records no base for the transition trace or event-to-step root. */
export const BlockCommitments = Schema.Struct({
  utxos: RootPair,
  transactions: RootPair,
  deposits: RootPair,
  withdrawals: RootPair,
  forced_transactions: RootPair,
  transition_trace: RootPair,
  event_to_step: RootPair,
});
export type BlockCommitments = Schema.Schema.Type<typeof BlockCommitments>;

/** The header either side of this one. Null at each end of the chain, and null
 * for both when the chain holds a single header. `height` is only the nullable,
 * legacy `blocks` row identifier retained for backwards compatibility. */
export const BlockNeighbour = Schema.Struct({
  height: Schema.NullOr(Schema.Number),
  header_hash: HexString,
});
export type BlockNeighbour = Schema.Schema.Type<typeof BlockNeighbour>;

export const BlockNeighbours = Schema.Struct({
  prev: Schema.NullOr(BlockNeighbour),
  next: Schema.NullOr(BlockNeighbour),
});
export type BlockNeighbours = Schema.Schema.Type<typeof BlockNeighbours>;

/** Which page of the block's transactions `rows` holds. */
export const RecordsPage = Schema.Struct({
  page: Schema.Number,
  pages: Schema.Number,
  records: Schema.Number,
});
export type RecordsPage = Schema.Schema.Type<typeof RecordsPage>;

export const BlockResponse = Schema.Struct({
  /** Which deployment answered, and how current its L2 source is. */
  midgard: Schema.optional(DeploymentContext),
  /** The block's Cardano settlement, reconciled across both sources. Replaces
   * the page's own separate index fetch, which swallowed every failure into a
   * sentence about index lag. */
  /** A block settles, so this is the block-settlement relationship and not the
   * whole union. Accepting every kind here meant a deposit-origin association
   * would decode on a block response, which is a shape the backend never sends
   * and a consumer would have to defend against for no reason. */
  cardano: Schema.optional(BlockSettlement),
  header: BlockHeader,
  rows: Schema.Array(BlockTxRow),
  da: Schema.NullOr(BlockDa),
  finalization: Schema.NullOr(BlockFinalization),
  /** Null when the block has no finalization journal row. Optional so a page
   * deployed ahead of its backend still decodes. */
  commitments: Schema.optional(Schema.NullOr(BlockCommitments)),
  neighbours: BlockNeighbours,
  /** Replica source only: the public source has `records`. */
  events: Schema.optional(BlockEvents),
  records: Schema.optional(BlockRecords),
  /** Public source only: the replica returns every transaction at once. */
  transactionsPage: Schema.optional(RecordsPage),
});
export type BlockResponse = Schema.Schema.Type<typeof BlockResponse>;

export const RecentBlockRow = Schema.Struct({
  height: Schema.NullOr(Schema.Number),
  header_hash: HexString,
  tx_id: Schema.NullOr(HexString),
  block_start_time: IsoTimestamp,
  block_end_time: IsoTimestamp,
  time_stamp_tz: IsoTimestamp,
  tx_count: Schema.Number,
  header_l2_transaction_count: Schema.Number,
  header_deposit_count: Schema.Number,
  header_withdrawal_count: Schema.Number,
  header_forced_transaction_count: Schema.Number,
  materialized_l2_transaction_count: Schema.Number,
  payload_retained_locally: Schema.Boolean,
  finalization_status: Schema.String,
});
export type RecentBlockRow = Schema.Schema.Type<typeof RecentBlockRow>;

export const RecentBlocksResponse = Schema.Struct({
  rows: Schema.Array(RecentBlockRow),
});
export type RecentBlocksResponse = Schema.Schema.Type<typeof RecentBlocksResponse>;

/** Height-to-hash resolution for search; the hash is the canonical block key. */
export const BlockByHeightResponse = Schema.Struct({
  header_hash: HexString,
});
export type BlockByHeightResponse = Schema.Schema.Type<typeof BlockByHeightResponse>;

export const TotalResponse = Schema.Struct({
  total: Schema.Number,
});
export type TotalResponse = Schema.Schema.Type<typeof TotalResponse>;

export const BlocksPageRow = Schema.Struct({
  height: Schema.NullOr(Schema.Number),
  header_hash: HexString,
  block_start_time: IsoTimestamp,
  block_end_time: IsoTimestamp,
  time_stamp_tz: IsoTimestamp,
  tx_count: Schema.Number,
  header_l2_transaction_count: Schema.Number,
  header_deposit_count: Schema.Number,
  header_withdrawal_count: Schema.Number,
  header_forced_transaction_count: Schema.Number,
  materialized_l2_transaction_count: Schema.Number,
  payload_retained_locally: Schema.Boolean,
  finalization_status: Schema.String,
});
export type BlocksPageRow = Schema.Schema.Type<typeof BlocksPageRow>;

export const BlocksPageResponse = paged(BlocksPageRow);
export type BlocksPageResponse = Schema.Schema.Type<typeof BlocksPageResponse>;

export const decodeBlockResponse = Schema.decodeUnknownSync(BlockResponse);
export const decodeRecentBlocks = Schema.decodeUnknownSync(RecentBlocksResponse);
export const decodeBlockByHeight = Schema.decodeUnknownSync(BlockByHeightResponse);
export const decodeTotal = Schema.decodeUnknownSync(TotalResponse);
export const decodeBlocksPage = Schema.decodeUnknownSync(BlocksPageResponse);
