import type { ForcedTxRow } from "@midgard-explorer/contracts";
import { reasonLabel } from "../../../lib/format";
import { StatusCell } from "./status";

/** The operator's verdict on a forced transaction, with its reason. */
export function ForcedVerdict({ row }: { row: ForcedTxRow }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1.5">
      <StatusCell status={row.operator_validity} />
      {row.operator_verdict_reason ? (
        <span className="mg-caption text-text-3">{reasonLabel(row.operator_verdict_reason)}</span>
      ) : null}
    </span>
  );
}
