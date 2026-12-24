import { formatTimestamp } from "../../../lib/format";

/** When a block, or a transaction in it, should become final; see
 * `lib/expectedFinal.ts`. */
export function ExpectedFinal({ iso }: { iso: string | null }) {
  if (iso === null) return null;
  return (
    <p className="mb-4 text-sm text-page-copy">
      Expected to become final after{" "}
      <strong className="font-semibold">{formatTimestamp(iso)}</strong>. An estimate: the
      block&apos;s time plus the challenge period.
    </p>
  );
}
