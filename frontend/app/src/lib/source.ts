import { cache } from "react";
import { notFound } from "next/navigation";
import type { DeploymentContext } from "@midgard-explorer/contracts";
import { api } from "./api";
import { viewerInit } from "./viewerInit";

/** The kind of source the backend last named. A backend that stops answering
 * must not turn a node's explorer into an operator's, with other pages. */
let knownKind: DeploymentContext["sourceKind"] | undefined;

/** Which source the backend reads, once per page render, or null when the
 * backend could not say. */
export const readSource = cache(async (): Promise<DeploymentContext | null> => {
  const source = await api.source(await viewerInit()).catch(() => null);
  knownKind = source?.sourceKind ?? knownKind;
  return source;
});

/** Whether the figures come from a Midgard node's public API rather than from
 * an operator's database. The node serves no asset index and no record of what
 * the operator submitted to Cardano, so those pages do not exist there. */
export const isNodeSource = async (): Promise<boolean> => {
  await readSource();
  return knownKind === "node";
};

/** Guards a page only an operator's database can fill. */
export async function requireOperatorSource(): Promise<void> {
  if (await isNodeSource()) notFound();
}
