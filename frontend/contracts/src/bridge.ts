// Generated from backend/contracts by `pnpm contracts:write` in backend/. Edit the source, not this copy.
import { Schema } from "effect";
import { HexString, IsoTimestamp, StatusString, paged, pagedOpen } from "./primitives";
import { ValueView } from "./transaction-view";

export const DepositRow = Schema.Struct({
  event_id: HexString,
  /** Null when the node learned of the deposit from a block rather than from
   * Cardano, as are the time and the address. */
  deposit_l1_tx_hash: Schema.NullOr(HexString),
  ledger_address: Schema.NullOr(Schema.String),
  status: StatusString,
  inclusion_time: Schema.NullOr(IsoTimestamp),
  projected_header_hash: Schema.NullOr(HexString),
  value: Schema.NullOr(ValueView),
});
export type DepositRow = Schema.Schema.Type<typeof DepositRow>;

export const DepositsPageResponse = pagedOpen(DepositRow);
export type DepositsPageResponse = Schema.Schema.Type<typeof DepositsPageResponse>;

export const WithdrawalRow = Schema.Struct({
  event_id: HexString,
  withdrawal_l1_tx_hash: Schema.NullOr(HexString),
  withdrawal_l1_output_index: Schema.NullOr(Schema.Number),
  l2_outref: Schema.NullOr(HexString),
  l2_value: Schema.NullOr(ValueView),
  /** The operator's own bytes, from the replica source only. */
  l2_value_raw: Schema.NullOr(HexString),
  l2_value_decode_error: Schema.NullOr(Schema.String),
  l1_address: Schema.NullOr(HexString),
  l1_address_bech32: Schema.NullOr(Schema.String),
  l1_address_decode_error: Schema.NullOr(Schema.String),
  /** Null until the node has validated the withdrawal (backend: string | null). */
  validity: Schema.NullOr(StatusString),
  status: StatusString,
  inclusion_time: Schema.NullOr(IsoTimestamp),
  projected_header_hash: Schema.NullOr(HexString),
});
export type WithdrawalRow = Schema.Schema.Type<typeof WithdrawalRow>;

export const WithdrawalsPageResponse = pagedOpen(WithdrawalRow);
export type WithdrawalsPageResponse = Schema.Schema.Type<typeof WithdrawalsPageResponse>;

export const ForcedTxRow = Schema.Struct({
  tx_order_id: HexString,
  tx_order_l1_tx_hash: Schema.NullOr(HexString),
  tx_order_l1_output_index: Schema.NullOr(Schema.Number),
  tx_id: HexString,
  /** The operator's verdict, read from the node's forced inclusion value:
   * `ForcedTxValid`, `ForcedTxInvalid`, or `Unknown` when the value does not
   * decode. Older nodes stored other codes here, so it stays an open string. */
  operator_validity: StatusString,
  /** For an invalid verdict, the rejection reason's name. Absent from older
   * backends. */
  operator_verdict_reason: Schema.optional(Schema.NullOr(Schema.String)),
  status: StatusString,
  inclusion_time: IsoTimestamp,
  projected_header_hash: Schema.NullOr(HexString),
});
export type ForcedTxRow = Schema.Schema.Type<typeof ForcedTxRow>;

export const ForcedTxsPageResponse = paged(ForcedTxRow);
export type ForcedTxsPageResponse = Schema.Schema.Type<typeof ForcedTxsPageResponse>;

export const decodeDepositsPage = Schema.decodeUnknownSync(DepositsPageResponse);
export const decodeWithdrawalsPage = Schema.decodeUnknownSync(WithdrawalsPageResponse);
export const decodeForcedTxsPage = Schema.decodeUnknownSync(ForcedTxsPageResponse);
