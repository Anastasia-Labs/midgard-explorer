import type { ReactNode } from "react";
import type { BlockRecords as Records } from "@midgard-explorer/contracts";
import { AddressLink } from "../../components/ui/domain/address";
import { ValueCell } from "../../components/ui/domain/amount";
import { Identifier } from "../../components/ui/domain/identifier";
import { OutputRef } from "../../components/ui/domain/outputref";
import { ForcedVerdict } from "../../components/ui/domain/forcedverdict";
import { StatusCell } from "../../components/ui/domain/status";

/** The deposits, withdrawals and forced transactions a block carries, each
 * linked to its own record. */
export function BlockRecords({ records }: { records: Records }) {
  return (
    <>
      <Section title="Deposits" count={records.deposits.length}>
        {records.deposits.map((r) => (
          <Row
            key={r.event_id}
            id={<OutputRef encoded={r.event_id} href={`/deposits?id=${r.event_id}`} />}
            detail={
              r.ledger_address === null ? null : (
                <>
                  To <AddressLink address={r.ledger_address} />
                </>
              )
            }
            end={r.value === null ? null : <ValueCell value={r.value} />}
          />
        ))}
      </Section>
      <Section title="Withdrawals" count={records.withdrawals.length}>
        {records.withdrawals.map((r) => (
          <Row
            key={r.event_id}
            id={<OutputRef encoded={r.event_id} href={`/withdrawals?id=${r.event_id}`} />}
            detail={r.validity === null ? null : <StatusCell status={r.validity} />}
            end={r.l2_value === null ? null : <ValueCell value={r.l2_value} />}
          />
        ))}
      </Section>
      <Section title="Forced transactions" count={records.forced_transactions.length}>
        {records.forced_transactions.map((r) => (
          <Row
            key={r.tx_order_id}
            id={<Identifier value={r.tx_id} href={`/transaction/${r.tx_id}`} />}
            detail={null}
            end={<ForcedVerdict row={r} />}
          />
        ))}
      </Section>
    </>
  );
}

function Section({
  title,
  count,
  children,
}: {
  title: string;
  count: number;
  children: ReactNode;
}) {
  if (count === 0) return null;
  return (
    <section className="border-b border-border last:border-b-0">
      <h3 className="px-4 pt-4 text-sm font-semibold text-text">
        {title} <span className="font-normal text-text-3">({count})</span>
      </h3>
      <ul className="divide-y divide-border">{children}</ul>
    </section>
  );
}

function Row({ id, detail, end }: { id: ReactNode; detail: ReactNode; end: ReactNode }) {
  return (
    <li className="grid items-center gap-x-6 gap-y-1.5 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto]">
      <span className="min-w-0">{id}</span>
      <span className="flex min-w-0 items-center gap-1.5 text-sm text-text-2">{detail}</span>
      <span className="min-w-0 sm:text-right">{end}</span>
    </li>
  );
}
