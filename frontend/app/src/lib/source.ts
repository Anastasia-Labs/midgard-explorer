import { cache } from "react";
import { notFound } from "next/navigation";
import type { DeploymentContext } from "@midgard-explorer/contracts";
import { api } from "./api";
import { viewerInit } from "./viewerInit";

/** Which source the backend reads, once per page render, or null when the
 * backend could not say. */
export const readSource = cache(async (): Promise<DeploymentContext | null> =>
  api.source(await viewerInit()).catch(() => null),
);

/** Whether the figures come from a Midgard node's public API rather than from
 * an operator's database. The node serves no asset index and no record of what
 * the operator submitted to Cardano, so those pages do not exist there. */
export const isNodeSource = async (): Promise<boolean> =>
  (await readSource())?.sourceKind === "node";

/** Guards a page only an operator's database can fill. */
export async function requireOperatorSource(): Promise<void> {
  if (await isNodeSource()) notFound();
}
