import type { RequestHandler } from "express";
import { logger } from "../logger";
import { probeManifest } from "../server/probes";
import { readinessRoute } from "../server/readiness";
import { getPublicAddress } from "./address";
import { getPublicDeposits, getPublicForcedTransactions, getPublicWithdrawals } from "./bridge";
import { probeNodeDeployment } from "./context";
import { UpstreamError } from "./nodeClient";
import {
  getPublicBlock,
  getPublicBlocksPage,
  getPublicMetrics,
  getPublicNetwork,
  getPublicRecentBlocks,
  getPublicRecentTransactions,
  getPublicSearch,
  getPublicTotalBlocks,
  getPublicTotalTransactions,
  getPublicTransaction,
  getPublicTransactionsPage,
} from "./routes";

/** Can this process serve the public source? Serving does not consult this:
 * with the node down, pages answer from what was read before. */
const publicReadiness = readinessRoute(
  { manifest: probeManifest, "node-deployment": probeNodeDeployment },
  { onFailure: (name, error) => logger.error(`Readiness probe failed for ${name}: ${String(error)}`) },
);

/** The replica handler serves this route unchanged: it reads no database. */
const SAME = "same" as const;

/** What each route does in the public source. A catalogue route that is not
 * here is one no Midgard node can answer, and does not exist in this source. */
const PUBLIC_ROUTES: Record<string, RequestHandler | typeof SAME> = {
  "/healthz": SAME,
  "/readyz": publicReadiness,
  "/api/openapi.json": SAME,
  "/api/source": SAME,
  "/api/vitals": SAME,
  "/api/l1/validators": SAME,
  "/api/l1/validator": SAME,

  "/api/network": getPublicNetwork,
  "/api/metrics": getPublicMetrics,
  "/api/search": getPublicSearch,
  "/api/blocks/recent": getPublicRecentBlocks,
  "/api/blocks/total": getPublicTotalBlocks,
  "/api/blocks/:page": getPublicBlocksPage,
  "/api/block": getPublicBlock,
  "/api/transaction": getPublicTransaction,
  "/api/transactions/recent": getPublicRecentTransactions,
  "/api/transactions/total": getPublicTotalTransactions,
  "/api/transactions/:page": getPublicTransactionsPage,
  "/api/address": getPublicAddress,
  "/api/deposits/:page": getPublicDeposits,
  "/api/withdrawals/:page": getPublicWithdrawals,
  "/api/forced-transactions/:page": getPublicForcedTransactions,
};

/** The handler a route uses in the public source, or null when it has none. */
export function publicHandler(path: string, replica: RequestHandler | null): RequestHandler | null {
  const entry = PUBLIC_ROUTES[path];
  if (entry === undefined) return null;
  if (entry === SAME) return replica;
  return async (req, res, next) => {
    try {
      await entry(req, res, next);
    } catch (error) {
      if (!(error instanceof UpstreamError)) throw error;
      if (error.retryAfterSeconds !== null) res.set("Retry-After", String(error.retryAfterSeconds));
      res.status(503).set("Cache-Control", "no-store").json({
        error: "The Midgard node did not answer this read.",
        upstream: error.reason,
        retryAfterSeconds: error.retryAfterSeconds,
      });
    }
  };
}
