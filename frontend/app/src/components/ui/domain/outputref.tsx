import { outputHref, outputRefOf } from "../../../lib/entities";
import { Identifier } from "./identifier";

/** An output reference as every page names one, `hash#index`, from its encoded
 * form. It leads to what made the output unless `href` says otherwise; null is
 * no link. */
export function OutputRef({
  encoded,
  href,
  tail = 8,
}: {
  encoded: string;
  href?: string | null;
  tail?: number;
}) {
  const ref = outputRefOf(encoded);
  const target = href === undefined && ref !== null ? outputHref(ref.txId, ref.index) : href;
  return (
    <Identifier
      value={ref === null ? encoded : `${ref.txId}#${ref.index}`}
      href={target ?? undefined}
      tail={tail}
    />
  );
}
