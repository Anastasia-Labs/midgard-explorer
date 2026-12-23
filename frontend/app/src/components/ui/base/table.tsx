import Link from "next/link";
import type { ReactNode } from "react";
import { InfoTip } from "./infotip";
import { LedgerRow, type LedgerRowSpec } from "./mobilerow";
import { EmptyState, ErrorState, TableSkeleton } from "./layout";

const HIDE_CLASS = {
  sm: "hidden sm:table-cell",
  md: "hidden md:table-cell",
  lg: "hidden lg:table-cell",
  xl: "hidden xl:table-cell",
  "2xl": "hidden 2xl:table-cell",
} as const;

type Breakpoint = keyof typeof HIDE_CLASS;
const ORDER: readonly Breakpoint[] = ["sm", "md", "lg", "xl", "2xl"];
/* Written out whole so Tailwind finds every class in the source. */
const LIST_HIDE: Record<Breakpoint, string> = {
  sm: "sm:hidden",
  md: "md:hidden",
  lg: "lg:hidden",
  xl: "xl:hidden",
  "2xl": "2xl:hidden",
};
const TABLE_SHOW: Record<Breakpoint, string> = {
  sm: "hidden sm:block",
  md: "hidden md:block",
  lg: "hidden lg:block",
  xl: "hidden xl:block",
  "2xl": "hidden 2xl:block",
};

/** The row list shows until every column fits, so a hidden column is never
 * unreachable: below this width its value is in the row instead. */
const stackBelow = (hidden: ReadonlyArray<Breakpoint | undefined>): Breakpoint =>
  hidden.reduce<Breakpoint>(
    (widest, at) => (at !== undefined && ORDER.indexOf(at) > ORDER.indexOf(widest) ? at : widest),
    "sm",
  );

export type Column<T> = {
  header: string;
  /** A short qualifier rendered under the header, always visible.
   *
   * A column that needs explaining is better served by a permanent second line
   * than by a control the reader has to find and open: the explanation is there
   * at the moment it is needed and costs no interaction. Keep it to a few
   * words; anything longer belongs in the page subtitle. */
  headerNote?: string;
  cell: (row: T) => ReactNode;
  align?: "right";
  hideBelow?: keyof typeof HIDE_CLASS;
};

export function DataTable<T>({
  columns,
  rows,
  keyOf,
  caption,
  state = "success",
  errorMessage,
  onRetry,
  emptyTitle = "No data yet",
  emptyHint,
  emptyAction,
  mobileRow,
}: {
  columns: Column<T>[];
  rows: readonly T[];
  keyOf: (row: T) => string;
  caption: string;
  state?: "loading" | "error" | "success";
  errorMessage?: string;
  onRetry?: () => void;
  emptyTitle?: string;
  emptyHint?: string | undefined;
  emptyAction?: ReactNode;
  mobileRow?: (row: T) => LedgerRowSpec;
}) {
  if (state === "loading") return <TableSkeleton />;
  if (state === "error") {
    return <ErrorState message={errorMessage ?? "Failed to load."} onRetry={onRetry} />;
  }
  if (rows.length === 0)
    return <EmptyState title={emptyTitle} hint={emptyHint} action={emptyAction} />;
  const at = stackBelow(columns.map((c) => c.hideBelow));

  return (
    <>
      {mobileRow ? (
        /* Below the stacking width: prioritized ledger rows separated by dividers. */
        <ul className={`divide-y divide-border ${LIST_HIDE[at]}`}>
          {rows.map((row) => (
            <li key={keyOf(row)}>
              <LedgerRow spec={mobileRow(row)} />
            </li>
          ))}
        </ul>
      ) : (
        /* Fallback: each row as a card with EVERY column's label/value,
           nothing is lost to hidden columns on small screens. */
        <ul className={`space-y-3 p-4 ${LIST_HIDE[at]}`}>
          {rows.map((row) => (
            <li
              key={keyOf(row)}
              className="rounded-lg border border-border bg-surface p-3 shadow-(--mg-shadow)"
            >
              <dl className="space-y-1.5">
                {columns.map((c) => (
                  <div key={c.header} className="flex items-start justify-between gap-3 text-sm">
                    <dt className="shrink-0 text-xs uppercase tracking-wide text-text-3">
                      {c.header}
                    </dt>
                    <dd className="min-w-0 text-right">{c.cell(row)}</dd>
                  </div>
                ))}
              </dl>
            </li>
          ))}
        </ul>
      )}

      {/* `relative` is load-bearing, not decoration. Without a positioned
          ancestor inside this scroller, an absolutely positioned descendant
          (every `sr-only` label is one) resolves its containing block to the
          initial one, so its offset counts towards the DOCUMENT's scroll area
          even though the table itself is clipped here. That is what pushed
          /deposits 106 px and /withdrawals 195 px sideways at 1280: the table
          scrolled correctly inside this box and the page scrolled too. */}
      <div className={`relative overflow-x-auto ${TABLE_SHOW[at]}`}>
        <table className="w-full text-sm">
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr className="border-b border-border-strong text-left text-micro uppercase tracking-wider text-text-3">
              {columns.map((c) => (
                <th
                  key={c.header}
                  scope="col"
                  className={`px-3 py-2.5 font-medium ${c.hideBelow ? HIDE_CLASS[c.hideBelow] : ""} ${c.align === "right" ? "text-right tabular-nums" : ""}`}
                >
                  {c.header}
                  {c.headerNote ? (
                    <span className="block text-micro font-normal normal-case tracking-normal text-text-3">
                      {c.headerNote}
                    </span>
                  ) : null}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr
                key={keyOf(row)}
                className="border-b border-border/60 transition-colors last:border-0 hover:bg-surface-2/50"
              >
                {columns.map((c) => (
                  <td
                    key={c.header}
                    /* py-2 rather than py-3: at py-3 a single-line row stood
                       61px tall and nine rows filled a laptop screen, which
                       reads as an empty page rather than a spacious one. The
                       reference explorers sit at 40-44px. */
                    className={`px-3 py-2 align-middle ${c.hideBelow ? HIDE_CLASS[c.hideBelow] : ""} ${c.align === "right" ? "text-right tabular-nums" : ""}`}
                  >
                    {c.cell(row)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

export function Pagination({
  page,
  hasNextPage,
  hrefFor,
  total,
  limit,
}: {
  page: number;
  hasNextPage: boolean;
  hrefFor: (page: number) => string;
  total?: number | undefined;
  limit?: number;
}) {
  // An empty list shows its empty state alone: no range, no dead page buttons.
  if (total === 0 && page === 1) return null;
  const totalPages =
    total !== undefined && limit !== undefined && limit > 0
      ? Math.max(1, Math.ceil(total / limit))
      : undefined;
  const from = limit !== undefined ? (page - 1) * limit + 1 : undefined;
  const to = limit !== undefined && total !== undefined ? Math.min(page * limit, total) : undefined;

  const pageWindow: number[] = [];
  if (totalPages !== undefined) {
    const start = Math.max(1, Math.min(page - 2, totalPages - 4));
    const end = Math.min(totalPages, start + 4);
    for (let p = start; p <= end; p++) pageWindow.push(p);
  }

  return (
    <nav
      aria-label="Pagination"
      className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3 text-sm"
    >
      <span className="text-text-3 tabular-nums">
        {from !== undefined && to !== undefined && total !== undefined
          ? from > total
            ? `No results on page ${page} · ${total.toLocaleString("en-US")} total`
            : `Showing ${from}–${to} of ${total.toLocaleString("en-US")}`
          : `Page ${page}`}
      </span>
      <div className="flex items-center gap-1">
        <PageLink href={hrefFor(1)} disabled={page === 1} label="First page">
          «
        </PageLink>
        <PageLink href={hrefFor(page - 1)} disabled={page === 1} label="Previous page">
          Prev
        </PageLink>
        {pageWindow.map((p) => (
          <PageLink key={p} href={hrefFor(p)} current={p === page} label={`Page ${p}`}>
            {p}
          </PageLink>
        ))}
        <PageLink href={hrefFor(page + 1)} disabled={!hasNextPage} label="Next page">
          Next
        </PageLink>
        <PageLink
          href={hrefFor(totalPages ?? page)}
          disabled={totalPages === undefined || page === totalPages}
          label="Last page"
        >
          »
        </PageLink>
      </div>
    </nav>
  );
}

function PageLink({
  href,
  children,
  label,
  disabled = false,
  current = false,
}: {
  href: string;
  children: ReactNode;
  label: string;
  disabled?: boolean;
  current?: boolean;
}) {
  const cls = [
    "inline-flex h-9 min-w-9 items-center justify-center rounded border px-2.5 text-sm tabular-nums transition-colors",
    current
      ? "border-accent/40 bg-accent/10 font-semibold text-accent"
      : "border-border-strong text-text hover:bg-surface-2",
    disabled ? "pointer-events-none opacity-40" : "",
  ].join(" ");

  if (disabled) {
    return (
      <span role="link" aria-disabled="true" aria-label={label} className={cls}>
        {children}
      </span>
    );
  }
  return (
    <Link
      href={href}
      prefetch={false}
      aria-label={label}
      aria-current={current ? "page" : undefined}
      className={cls}
    >
      {children}
    </Link>
  );
}

export function DecodeWarn({ error }: { error: string | null }) {
  if (error === null) return null;
  return (
    <span className="inline-flex items-center gap-1">
      <span className="inline-flex items-center gap-1 rounded-full border border-warning/30 bg-warning/10 px-2 py-0.5 text-xs text-warning">
        Partial decode
      </span>
      <InfoTip
        subject="partial decode"
        term="partialDecode"
        explain="This specific row has one or more unavailable fields."
      />
    </span>
  );
}
