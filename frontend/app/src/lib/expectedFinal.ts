import type { BlockFinalization } from "@midgard-explorer/contracts";
import { api, type FetchInit } from "./api";
import { isNodeSource } from "./source";

/** The statuses of a block still open to challenge. */
const CHALLENGEABLE = new Set(["observed_waiting_stability", "waiting_to_merge"]);

/** The earliest a block on Cardano should become final: its time plus the
 * challenge period, which only a node's public API publishes. Null when that is
 * not known, or the period is over. */
export async function expectedFinal(
  finalization: BlockFinalization | null,
  init: FetchInit,
): Promise<string | null> {
  if (finalization === null || !CHALLENGEABLE.has(finalization.status)) return null;
  if (!(await isNodeSource())) return null;
  const network = await api.network(init).catch(() => null);
  if (network === null) return null;
  const end = Date.parse(finalization.blockEndTime) + network.protocol.blockMaturityMs;
  return new Date(end).toISOString();
}
