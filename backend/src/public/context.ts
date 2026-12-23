import { config } from "../config";
import { loadManifest } from "../db/manifest";
import type { L2Source } from "../db/source";
import { Chain } from "./chain";
import { NodeClient } from "./nodeClient";
import { Recent } from "./recent";
import { Transactions } from "./transactions";

/** The public source's one node, and what this process holds of it. */
export type PublicContext = {
  node: NodeClient;
  chain: Chain;
  transactions: Transactions;
  recent: Recent;
};

let context: PublicContext | null = null;

export function publicContext(): PublicContext {
  if (context === null) {
    if (config.MIDGARD_NODE_URL === undefined) throw new Error("the public source needs MIDGARD_NODE_URL");
    const node = new NodeClient(config.MIDGARD_NODE_URL);
    const transactions = new Transactions(node);
    context = { node, transactions, recent: new Recent(), chain: new Chain(node, transactions.keep) };
  }
  return context;
}

/** The public source, described the way `readL2Source` describes a database. */
export async function readPublicSource(): Promise<L2Source> {
  const { readAt, stale } = await publicContext().chain.current();
  return {
    kind: "node",
    database: "mg-node",
    observedAsOf: new Date(readAt).toISOString(),
    lagSeconds: null,
    freshness: stale ? "stale" : "live",
  };
}

/** Whether the node follows the deployment the manifest names. The hub oracle
 * policy is minted once per deployment, so it tells two of them apart. */
export async function probeNodeDeployment(): Promise<void> {
  const { node, chain } = publicContext();
  const { network, entries } = loadManifest(config.MIDGARD_MANIFEST_PATH);
  const [info] = await Promise.all([node.protocolInfo(), chain.current()]);
  const hubOracle = entries.find((entry) => entry.entryName === "hubOracleMint")?.scriptHash;
  if (info.network.toLowerCase() !== network || info.hubOraclePolicyId !== hubOracle) {
    throw new Error("the node follows another deployment than the manifest names");
  }
  if (chain.stale) throw new Error("the node stopped answering");
}
