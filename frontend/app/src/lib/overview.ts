import { api, type FetchInit } from "./api";
import { isNodeSource } from "./source";

const settled = <A>(result: PromiseSettledResult<A>): A | null =>
  result.status === "fulfilled" ? result.value : null;

/** Every panel degrades independently: one failing endpoint must not blank the
 * whole overview, so each result is settled and reported as null on failure. */
export async function getOverviewData(init?: FetchInit) {
  const nodeSource = await isNodeSource();
  const [blocks, txs, totalB, totalT, metrics, l1, network] = await Promise.allSettled([
    api.recentBlocks(init),
    api.recentTxs(init),
    nodeSource ? null : api.totalBlocks(init),
    nodeSource ? null : api.totalTxs(init),
    api.metrics(init),
    nodeSource ? null : api.cardanoActivitySummary(init),
    nodeSource ? api.network(init) : null,
  ]);
  // A node's own summary has the totals.
  const chain = settled(network);
  return {
    recentBlocks: settled(blocks)?.rows ?? null,
    recentTxs: settled(txs)?.rows ?? null,
    totalBlocks: chain?.blocks ?? settled(totalB)?.total ?? null,
    totalTxs: chain?.transactions ?? settled(totalT)?.total ?? null,
    metrics: settled(metrics),
    l1: settled(l1),
    network: chain,
  };
}
