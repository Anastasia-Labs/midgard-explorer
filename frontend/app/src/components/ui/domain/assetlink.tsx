"use client";

import Link from "next/link";
import { assetUnit } from "../../../lib/asset";
import { useNodeSource } from "../../shell/SourceContext";
import { AssetName } from "./asset";

/** An asset by name, linked to its page where the source can fill one. */
export function AssetLink({ policyId, nameHex }: { policyId: string; nameHex: string }) {
  if (useNodeSource()) {
    return (
      <span className="min-w-0 text-text">
        <AssetName nameHex={nameHex} />
      </span>
    );
  }
  return (
    <Link
      href={`/asset/${assetUnit(policyId, nameHex)}`}
      className="min-w-0 text-link hover:text-link-hover hover:underline"
    >
      <AssetName nameHex={nameHex} />
    </Link>
  );
}
