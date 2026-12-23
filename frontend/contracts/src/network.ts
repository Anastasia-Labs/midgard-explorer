// Generated from backend/contracts by `pnpm contracts:write` in backend/. Edit the source, not this copy.
import { Schema } from "effect";
import { Hash28, IsoTimestamp } from "./primitives";

/**
 * How far each stretch of the chain has come, and whether the node behind this
 * explorer is keeping up. Public source only: it is read from the node's own
 * status, which the replica source does not have.
 */

/** The newest block at one level. Levels build on each other: a merged block
 * is also safe. */
export const ChainLevel = Schema.Struct({
  /** The settlement status the explorer shows for a block at this level. */
  status: Schema.String,
  header_hash: Hash28,
});
export type ChainLevel = Schema.Schema.Type<typeof ChainLevel>;

export const NetworkResponse = Schema.Struct({
  network: Schema.String,
  /** When the node last answered this explorer. */
  observedAt: IsoTimestamp,
  node: Schema.Struct({
    /** False while the node does not answer, or answers that it is not ready. */
    ready: Schema.Boolean,
    reasons: Schema.Array(Schema.String),
    /** Whether the operator's unconfirmed transactions are arriving. Null when
     * the node follows no operator directly. */
    live: Schema.NullOr(Schema.Boolean),
  }),
  blocks: Schema.Number,
  transactions: Schema.Number,
  pendingTransactions: Schema.Number,
  /** What blocks carry besides transactions. */
  deposits: Schema.Number,
  withdrawals: Schema.Number,
  forcedTransactions: Schema.Number,
  levels: Schema.Array(ChainLevel),
  protocol: Schema.Struct({
    /** Fee in lovelace: `minFeeA` for each byte plus `minFeeB`. */
    minFeeA: Schema.String,
    minFeeB: Schema.String,
    /** How long a block on Cardano can be challenged before it merges. */
    blockMaturityMs: Schema.Number,
    /** How long a deposit, withdrawal or forced transaction waits on Cardano
     * before a block must include it. */
    eventWaitMs: Schema.Number,
  }),
});
export type NetworkResponse = Schema.Schema.Type<typeof NetworkResponse>;

export const decodeNetwork = Schema.decodeUnknownSync(NetworkResponse);
