import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

/**
 * A Midgard node's public HTTP API, answered from the whole of one small chain
 * as a real node returned it (test/fixtures/mg-node-2026-12-23.json). Tests
 * change `chain` to make things happen on it.
 */

type Row = Record<string, any>;
export type StandInChain = {
  protocolInfo: Row;
  syncStatus: Row;
  /** Every list is newest first, as the node answers it. */
  blocks: Row[];
  /** Each block's own answer; what `blocks` says of it wins. */
  details: Record<string, Row>;
  txs: Row[];
  deposits: Row[];
  withdrawals: Row[];
  depositStatus: Record<string, Row>;
  withdrawalStatus: Record<string, Row>;
  forced: Row[];
  txStatus: Record<string, { status: number; body: Row }>;
  /** One address, its unspent outputs and its transactions. */
  address: { address: string; utxos: Row[]; txs: string[] };
};

const FIXTURE = new URL("../fixtures/mg-node-2026-12-23.json", import.meta.url);
const LEVELS = ["soft", "landed", "safe", "merged", "final"];

export const readChain = (): StandInChain => JSON.parse(readFileSync(FIXTURE, "utf8"));

const bodyOf = async (req: IncomingMessage): Promise<string> => {
  let body = "";
  for await (const chunk of req) body += chunk;
  return body;
};

export async function startStandInNode(chain: StandInChain) {
  const node = {
    chain,
    /** Answers with this status alone while it is set. */
    refuse: null as number | null,
    /** Takes requests and answers none while it is set. */
    hang: false,
    /** Every path asked for, in order. */
    reads: [] as string[],
    url: "",
    stop: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };

  const answer = (path: string, q: URLSearchParams, body: string): { status: number; body: unknown } => {
    const { chain } = node;
    const ok = (value: unknown) => (value === undefined ? { status: 404, body: { error: "not_found" } } : { status: 200, body: value });
    // The cursor is the position of the next row.
    const page = (key: string, rows: Row[]) => {
      const from = Number(q.get("cursor") ?? 0);
      const to = from + Number(q.get("limit") ?? 25);
      return ok({ [key]: rows.slice(from, to), nextCursor: to < rows.length ? String(to) : null });
    };
    const block = q.get("header_hash");
    const inBlock = (rows: Row[]) => (block === null ? rows : rows.filter((row) => row.headerHash === block));
    const address = q.get("address");
    const owned = (rows: Row[]) => inBlock(rows).filter((row) => address === null || row.owner === address);
    const event = (statuses: Record<string, Row>) => {
      const cardano = q.get("cardano_tx_hash");
      if (cardano === null) return ok(statuses[q.get("event_id")!]);
      const made = Object.values(statuses).filter((row) => row.cardanoTxHash === cardano);
      return made.length > 1 ? { status: 409, body: { error: "several" } } : ok(made[0]);
    };
    switch (path) {
      case "/protocol-info":
        return ok(chain.protocolInfo);
      case "/sync-status":
        return ok(chain.syncStatus);
      case "/blocks": {
        const least = LEVELS.indexOf(q.get("head") ?? "soft");
        return page("blocks", chain.blocks.filter((row) => LEVELS.indexOf(row.headLevel) >= least));
      }
      case "/block": {
        const row = chain.blocks.find((row) => row.headerHash === block);
        return ok(row && { ...chain.details[block!], ...row, ...(page("hashes", chain.details[block!]!.hashes).body as Row) });
      }
      case "/txs":
        // It lists only the transactions whose contents it keeps.
        return page("txs", inBlock(chain.txs).filter((tx) => tx.tx !== null && (address === null || (address === chain.address.address && chain.address.txs.includes(tx.txId)))));
      case "/tx": {
        const tx = chain.txs.find((row) => row.txId === q.get("tx_hash"));
        if (tx?.tx === null) return { status: 410, body: { error: "pruned", headerHash: tx.headerHash, blockTime: tx.blockTime } };
        return ok(tx);
      }
      case "/tx-status":
        return chain.txStatus[q.get("tx_hash")!] ?? ok(undefined);
      case "/utxos":
        if (q.has("by-outrefs")) {
          const refs = JSON.parse(body) as string[];
          const key = (outref: string) => `${outref.slice(6, 70)}#${parseInt(outref.slice(72), 16)}`;
          return ok({ utxos: chain.address.utxos.flatMap((row) => (refs.includes(key(row.outref)) ? [{ ...row, outref: key(row.outref) }] : [])) });
        }
        return page("utxos", address === chain.address.address ? chain.address.utxos : []);
      case "/deposits":
        return page("deposits", owned(chain.deposits));
      case "/withdrawals":
        return page("withdrawals", owned(chain.withdrawals));
      case "/deposit-status":
        return event(chain.depositStatus);
      case "/withdrawal-status":
        return event(chain.withdrawalStatus);
      case "/forced-transactions":
        return page("forcedTransactions", inBlock(chain.forced));
      default:
        return ok(undefined);
    }
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://node");
    node.reads.push(req.url!);
    while (node.hang) await delay(20);
    const { status, body } = node.refuse === null ? answer(url.pathname, url.searchParams, await bodyOf(req)) : { status: node.refuse, body: {} };
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  node.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return node;
}
