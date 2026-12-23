import type { AddressResponse, ValueView } from "@midgard-explorer/contracts";
import { ValueCell } from "../../components/ui/domain/amount";
import { OutputRef } from "../../components/ui/domain/outputref";
import { StatusCell } from "../../components/ui/domain/status";
import { Card } from "../../components/ui/base/layout";
import { DataTable } from "../../components/ui/base/table";
import { Timestamp } from "../../components/ui/base/timestamp";

type BridgeRecord = {
  kind: "Deposit" | "Withdrawal";
  id: string;
  href: string;
  status: string;
  time: string | null;
  value: ValueView | null;
};

/** An address's deposits and withdrawals together, newest first. */
export const bridgeRecords = (data: AddressResponse): BridgeRecord[] =>
  [
    ...(data.deposits ?? []).map((r) => ({
      kind: "Deposit" as const,
      id: r.event_id,
      href: `/deposits?id=${r.event_id}`,
      status: r.status,
      time: r.inclusion_time,
      value: r.value,
    })),
    ...(data.withdrawals ?? []).map((r) => ({
      kind: "Withdrawal" as const,
      id: r.event_id,
      href: `/withdrawals?id=${r.event_id}`,
      status: r.status,
      time: r.inclusion_time,
      value: r.l2_value,
    })),
  ].sort((a, b) => (b.time ?? "").localeCompare(a.time ?? ""));

const amount = (r: BridgeRecord) =>
  r.value === null ? <span className="text-text-3">Unknown</span> : <ValueCell value={r.value} />;

export function BridgeTab({ records }: { records: BridgeRecord[] }) {
  return (
    <Card>
      <DataTable
        caption="Deposits and withdrawals of this address"
        columns={[
          { header: "Kind", cell: (r) => r.kind },
          { header: "Record", cell: (r) => <OutputRef encoded={r.id} href={r.href} /> },
          { header: "Status", cell: (r) => <StatusCell status={r.status} /> },
          { header: "Value", cell: amount, align: "right" },
          {
            header: "Time",
            cell: (r) => <Timestamp iso={r.time} />,
            hideBelow: "sm",
            align: "right",
          },
        ]}
        mobileRow={(r) => ({
          primary: (
            <span className="inline-flex items-center gap-2">
              {r.kind} <OutputRef encoded={r.id} href={r.href} tail={6} />
            </span>
          ),
          status: <StatusCell status={r.status} />,
          meta: <Timestamp iso={r.time} />,
          secondary: amount(r),
        })}
        rows={records}
        keyOf={(r) => r.id}
        emptyTitle="No deposits or withdrawals"
      />
    </Card>
  );
}
