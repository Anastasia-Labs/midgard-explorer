import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as contracts from "../contracts/index.js";
import { readChain, startStandInNode } from "./helpers/standInNode.mjs";

/**
 * The public source, served in process from a stand-in node that answers a
 * real node's small chain. No database is configured or reachable.
 */

const original = readChain();
let node: Awaited<ReturnType<typeof startStandInNode>>;
let api: Server;
let base = "";

const get = async (path: string) => {
  const res = await fetch(base + path);
  return { status: res.status, body: JSON.parse(await res.text()) };
};
const ok = async <T,>(path: string, decode: (input: unknown) => T): Promise<T> => {
  const { status, body } = await get(path);
  expect(status, `${path}: ${JSON.stringify(body).slice(0, 200)}`).toBe(200);
  return decode(body);
};

beforeAll(async () => {
  node = await startStandInNode(readChain());
  const manifestPath = join(mkdtempSync(join(tmpdir(), "public-")), "manifest.json");
  writeFileSync(manifestPath, gunzipSync(readFileSync(new URL("./fixtures/manifest-v1-f4cf28ca1-preprod-testing.json.gz", import.meta.url))));
  // Read when the server's modules load, so set before importing them.
  Object.assign(process.env, {
    L2_SOURCE: "public",
    MIDGARD_NODE_URL: node.url,
    MIDGARD_MANIFEST_PATH: manifestPath,
    BLOCKS_PER_PAGE: "3",
    TRANSACTIONS_PER_PAGE: "4",
  });
  const { loadManifest } = await import("../src/db/manifest.js");
  const hubOracle = loadManifest(manifestPath).entries.find((entry) => entry.entryName === "hubOracleMint")!.scriptHash;
  original.protocolInfo.hubOraclePolicyId = hubOracle;
  const { createApp } = await import("../src/server/server.js");
  api = createApp().listen(0, "127.0.0.1");
  await new Promise((resolve) => api.once("listening", resolve));
  base = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
  vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
});

beforeEach(() => {
  node.chain = structuredClone(original);
  node.refuse = null;
  node.hang = false;
  // Past every short-lived answer and the request limit of the case before.
  vi.setSystemTime(Date.now() + 120_000);
});

afterAll(async () => {
  vi.useRealTimers();
  api.closeAllConnections();
  await new Promise((resolve) => api.close(resolve));
  await node.stop();
});

/** A block after the tip, carrying nothing but what `extra` says. */
const extend = (headerHash: string, extra: Record<string, unknown> = {}) => {
  const tip = node.chain.blocks[0]!;
  const block = { ...tip, depositCount: 0, headerHash, parentHash: tip.headerHash, headLevel: "landed", ...extra };
  node.chain.blocks.unshift(block);
  node.chain.details[headerHash] = { ...node.chain.details[tip.headerHash], hashes: [], nextCursor: null };
};

describe("lists", () => {
  it("shows the newest transactions of a long block without reading all of it", async () => {
    const headerHash = "e3".repeat(28);
    const { tx } = original.txs.at(-1)!;
    const hashes = Array.from({ length: 1_050 }, (_, i) => i.toString(16).padStart(64, "0"));
    extend(headerHash, { l2TransactionCount: hashes.length, forcedTransactionCount: 1 });
    node.chain.details[headerHash]!.hashes = hashes;
    const newest = [...hashes].reverse();
    const listed = newest.map((txId) => ({ txId, tx, headerHash, blockTime: node.chain.blocks[0]!.blockEndTime, forced: false }));
    node.chain.txs.unshift({ ...listed[0]!, txId: "ff".repeat(32), forced: true }, ...listed);
    await ok("/api/blocks/1", contracts.decodeBlocksPage);

    node.reads = [];
    const recent = await ok("/api/transactions/recent", contracts.decodeRecentTxs);
    expect(recent.rows.map((row) => row.tx_id)).toEqual(newest.slice(0, recent.rows.length));
    expect(recent.rows.length).toBeGreaterThan(1);
    expect(node.reads.length).toBeLessThanOrEqual(1);
  });

  it("finds a waiting deposit or withdrawal however many are newer", async () => {
    const waiting = { headerHash: null, blockTime: null, status: "awaiting" };
    const ids = Array.from({ length: 250 }, (_, i) => `d8799f5820${i.toString(16).padStart(64, "0")}00ff`);
    node.chain.deposits.unshift(...ids.map((eventId) => ({ ...original.deposits[0]!, ...waiting, eventId })));
    node.chain.withdrawals.unshift(...ids.map((eventId) => ({ ...original.withdrawals[0]!, ...waiting, eventId })));
    const eventId = ids[150]!;
    node.chain.depositStatus[eventId] = { eventId, projectedHeaderHash: null, status: "awaiting" };
    node.chain.withdrawalStatus[eventId] = { eventId, headerHash: null, status: "awaiting" };
    const deposits = await ok(`/api/deposits/1?id=${eventId}`, contracts.decodeDepositsPage);
    expect(deposits.rows).toMatchObject([{ event_id: eventId, status: "awaiting" }]);
    const withdrawals = await ok(`/api/withdrawals/1?id=${eventId}`, contracts.decodeWithdrawalsPage);
    expect(withdrawals.rows).toMatchObject([{ event_id: eventId, status: "awaiting" }]);
  });

  it("pages every block newest first, none with a number", async () => {
    const rows = [];
    for (let page = 1, more = true; more; page += 1) {
      const answer = await ok(`/api/blocks/${page}`, contracts.decodeBlocksPage);
      expect(answer.total).toBe(original.blocks.length);
      rows.push(...answer.rows);
      more = answer.hasNextPage;
    }
    expect(rows.map((row) => row.header_hash)).toEqual(original.blocks.map((row) => row.headerHash));
    expect(rows.every((row) => row.height === null)).toBe(true);
  });

  it("pages every transaction newest first across blocks, those waiting for a block before all", async () => {
    const waiting = node.chain.txs[0]!;
    Object.assign(waiting, { headerHash: null, blockTime: null, forced: false });
    const block = node.chain.blocks.find((row) => row.headerHash === original.txs[0]!.headerHash)!;
    // The block that carried it is replaced by one that does not.
    block.headerHash = "e1".repeat(28);
    block.l2TransactionCount = 0;
    const above = node.chain.blocks[node.chain.blocks.indexOf(block) - 1]!;
    above.parentHash = block.headerHash;
    above.headerHash = "e2".repeat(28);
    node.chain.blocks.splice(0, node.chain.blocks.indexOf(above));

    const rows = [];
    for (let page = 1, more = true; more; page += 1) {
      const answer = await ok(`/api/transactions/${page}`, contracts.decodeTxsPage);
      rows.push(...answer.rows);
      more = answer.hasNextPage;
    }
    const inBlockOrder = node.chain.blocks.flatMap((row) => [...(original.details[row.headerHash]?.hashes ?? [])].reverse());
    expect(rows.map((row) => row.tx_id)).toEqual([waiting.txId, ...inBlockOrder]);
    expect(rows[0]).toMatchObject({ status: "accepted", height: null });
    expect(rows.every((row) => row.transaction !== null)).toBe(true);
  });

  it("shows a deposit the node knows but no longer lists, without its amount", async () => {
    const { eventId } = node.chain.deposits.shift()!;
    const { rows } = await ok(`/api/deposits/1?id=${eventId}`, contracts.decodeDepositsPage);
    expect(rows).toMatchObject([{ event_id: eventId, value: null, status: node.chain.depositStatus[eventId]!.status }]);
  });

  it("lists deposits, withdrawals and forced transactions", async () => {
    const deposits = await ok("/api/deposits/1", contracts.decodeDepositsPage);
    expect(deposits.rows.map((row) => row.event_id)).toEqual(original.deposits.map((row) => row.eventId));
    const one = await ok(`/api/deposits/1?id=${original.deposits[1]!.eventId}`, contracts.decodeDepositsPage);
    expect(one.rows).toEqual([deposits.rows[1]]);
    const withdrawals = await ok("/api/withdrawals/1", contracts.decodeWithdrawalsPage);
    expect(withdrawals.rows.map((row) => row.event_id)).toEqual(original.withdrawals.map((row) => row.eventId));
    const forced = await ok("/api/forced-transactions/1", contracts.decodeForcedTxsPage);
    expect(forced.rows.map((row) => row.tx_order_id)).toEqual(original.forced.map((row) => row.orderId));
  });
});

describe("a block", () => {
  const withTxs = original.blocks.find((row) => row.l2TransactionCount > 1)!;

  it("shows its transactions, its neighbours and which roots it changed", async () => {
    const at = node.chain.blocks.findIndex((row) => row.headerHash === withTxs.headerHash);
    const parent = original.blocks[at + 1]!;
    const block = await ok(`/api/block?header_hash=${withTxs.headerHash}`, contracts.decodeBlockResponse);
    expect(block.rows.map((row) => row.tx_id)).toEqual([...original.details[withTxs.headerHash]!.hashes].reverse());
    expect(block.neighbours.prev?.header_hash).toBe(parent.headerHash);
    expect(block.neighbours.next?.header_hash).toBe(original.blocks[at - 1]!.headerHash);
    expect(block.commitments?.utxos).toMatchObject({ base: parent.utxosRoot, expected: withTxs.utxosRoot, changed: true });
  });

  it("names its Cardano transaction only when the node has it", async () => {
    const path = `/api/block?header_hash=${withTxs.headerHash}`;
    const known = await ok(path, contracts.decodeBlockResponse);
    expect(known.finalization?.submitted_tx_hash).toBe(withTxs.cardanoTxHash);
    expect(known.cardano).toBeDefined();
    vi.setSystemTime(Date.now() + 60_000);
    node.chain.blocks.find((row) => row.headerHash === withTxs.headerHash)!.cardanoTxHash = null;
    const unknown = await ok(path, contracts.decodeBlockResponse);
    expect(unknown.finalization?.submitted_tx_hash).toBeNull();
    expect(unknown.cardano).toBeUndefined();
  });

  it("is asked for again after the node did not know it for a moment", async () => {
    const headerHash = "f2".repeat(28);
    extend(headerHash, { l2TransactionCount: withTxs.l2TransactionCount });
    const txs = original.txs.filter((row) => row.headerHash === withTxs.headerHash).map((row) => Object.assign({}, row, { headerHash }));
    await ok("/api/blocks/1", contracts.decodeBlocksPage);

    const block = node.chain.blocks.shift()!;
    expect((await get(`/api/block?header_hash=${headerHash}`)).status).toBe(503);
    node.chain.blocks.unshift(block);
    node.chain.txs.unshift(...txs);
    const { rows } = await ok(`/api/block?header_hash=${headerHash}`, contracts.decodeBlockResponse);
    expect(rows.map((row) => row.tx_id)).toEqual(txs.map((row) => row.txId));
  });

  it("disappears when the chain leaves it", async () => {
    extend("f0".repeat(28));
    expect((await get(`/api/block?header_hash=${"f0".repeat(28)}`)).status).toBe(200);
    node.chain.blocks.shift();
    extend("f1".repeat(28));
    vi.setSystemTime(Date.now() + 10_000);
    expect((await get(`/api/block?header_hash=${"f0".repeat(28)}`)).status).toBe(404);
    const blocks = await ok("/api/blocks/1", contracts.decodeBlocksPage);
    expect(blocks.rows[0]).toMatchObject({ header_hash: "f1".repeat(28) });
  });
});

describe("a transaction", () => {
  const view = (txId: string) => ok(`/api/transaction?tx_hash=${txId}`, contracts.decodeTransactionResponse);

  it("resolves its spent inputs from the transactions and deposits that made them", async () => {
    const depositIds = new Set((await ok("/api/deposits/1", contracts.decodeDepositsPage)).rows.map((row) => row.event_id.slice(10, 74)));
    const txIds = new Set(original.txs.map((row) => row.txId));
    let fromTransactions = 0;
    let fromDeposits = 0;
    for (const { txId } of original.txs) {
      const { transaction } = await view(txId);
      for (const input of transaction!.inputs) {
        if (txIds.has(input.txId)) fromTransactions += 1;
        else if (depositIds.has(input.txId)) fromDeposits += 1;
        else continue;
        expect(input.resolved, `${txId} spends ${input.txId}`).not.toBeNull();
      }
    }
    expect(fromTransactions).toBeGreaterThan(0);
    expect(fromDeposits).toBeGreaterThan(0);
  });

  it("says when the node no longer keeps its contents", async () => {
    // Not read by any case before, so not held.
    const { txId, tx, ...rest } = original.txs.at(-1)!;
    node.chain.txs.push({ ...rest, txId: "ab".repeat(32), tx: null });
    const answer = await view("ab".repeat(32));
    expect(answer.transaction).toBeNull();
    expect(answer.decodeError?.code).toBe("pruned");
    expect(answer.inclusion?.header_hash).toBe(rest.headerHash);
  });

  it("shows a forced transaction its block rejected, with the order and the reason", async () => {
    const forced = original.forced.find((row) => row.verdict === "rejected")!;
    expect(await view(forced.txId)).toMatchObject({
      status: "rejected",
      transaction: null,
      rejection: { reasonCode: forced.reason, reasonDetail: forced.reasonDetail },
      forced: { tx_order_id: forced.orderId, projected_header_hash: forced.headerHash },
    });
  });

  it("shows a forced transaction its block applied, with the order", async () => {
    const forced = original.forced.find((row) => row.verdict === "applied")!;
    const answer = await view(forced.txId);
    expect(answer).toMatchObject({
      status: "committed",
      inclusion: { header_hash: forced.headerHash },
      forced: { tx_order_id: forced.orderId },
    });
    expect(answer.transaction?.inputs.every((input) => input.resolved !== null)).toBe(true);
  });
});

describe("an address", () => {
  it("shows its balance, unspent outputs, history and bridge records", async () => {
    const { address, utxos, txs } = original.address;
    const answer = await ok(`/api/address?address=${address}`, contracts.decodeAddressResponse);
    expect(answer.utxoCount).toBe(utxos.length);
    const total = answer.utxos.reduce((sum, row) => sum + BigInt(row.value!.lovelace), 0n);
    expect(BigInt(answer.balance.lovelace)).toBe(total);
    expect(answer.history.map((row) => row.tx_id)).toEqual(txs);
    expect(answer.txCount).toBe(txs.length);
    expect(answer.deposits?.map((row) => row.event_id)).toEqual(
      original.deposits.filter((row) => row.owner === address).map((row) => row.eventId),
    );
  });
});

describe("an address with many unspent outputs", () => {
  it("reads those past the first hundred once for all its pages", async () => {
    const { address, utxos } = node.chain.address;
    node.chain.address.utxos = Array.from({ length: 250 }, () => utxos[0]!);
    const pages = [1, 2, 3].map((page) => `/api/address?address=${address}&page=${page}`);
    node.reads = [];
    for (const path of pages) await ok(path, contracts.decodeAddressResponse);
    const reads = node.reads.filter((path) => path.startsWith("/utxos?") && path.includes("cursor"));
    expect(reads).toHaveLength(2);
  });
});

describe("a transaction no block carries yet", () => {
  it("leads its address's history as accepted", async () => {
    const { address, txs } = original.address;
    node.chain.txs.unshift({ ...original.txs[0]!, txId: "ac".repeat(32), headerHash: null, blockTime: null, forced: false });
    node.chain.address.txs = ["ac".repeat(32), ...txs];
    const { history, latestActivity } = await ok(`/api/address?address=${address}`, contracts.decodeAddressResponse);
    expect(history.map((row) => row.tx_id)).toEqual(node.chain.address.txs);
    expect(history[0]).toMatchObject({ status: "accepted", header_hash: null, time_stamp_tz: null, finalization_status: null });
    expect(latestActivity).not.toBeNull();
  });

  it("says since when it has waited", async () => {
    const waiting = async () => (await ok("/api/metrics", contracts.decodeMetrics)).waiting;
    await ok("/api/blocks/1", contracts.decodeBlocksPage);
    vi.setSystemTime(Date.now() + 20_000);
    expect(await waiting()).toMatchObject({ transactions: 0, since: null });

    node.chain.txs.unshift({ ...original.txs[0]!, txId: "ac".repeat(32), headerHash: null, blockTime: null, forced: false });
    vi.setSystemTime(Date.now() + 20_000);
    const { since } = await waiting();
    expect(Math.abs(Date.parse(since!) - Date.now())).toBeLessThan(5_000);
    vi.setSystemTime(Date.now() + 3_600_000);
    expect(await waiting()).toMatchObject({ transactions: 1, since });

    // What a block leaves behind came after it.
    const blockEndTime = new Date(Date.now() - 1_000).toISOString();
    extend("e4".repeat(28), { blockEndTime });
    vi.setSystemTime(Date.now() + 20_000);
    expect(await waiting()).toMatchObject({ transactions: 1, since: blockEndTime });
  });
});

describe("search", () => {
  it("finds each kind of record by its complete identifier", async () => {
    const hits = async (q: string) => (await get(`/api/search?q=${q}`)).body.hits;
    const [block, tx, deposit] = [original.blocks[0]!, original.txs[0]!, original.deposits[0]!];
    expect(await hits(block.headerHash)).toMatchObject([{ kind: "block", headerHash: block.headerHash }]);
    expect(await hits(tx.txId)).toMatchObject([{ kind: "transaction", headerHash: tx.headerHash }]);
    expect(await hits(deposit.cardanoTxHash)).toMatchObject([{ kind: "deposit", eventId: deposit.eventId }]);
    expect(await hits(original.address.address)).toMatchObject([{ kind: "address" }]);
    expect(await hits(block.cardanoTxHash)).toMatchObject([{ kind: "block", headerHash: block.headerHash }]);
    expect(await hits("12".repeat(32))).toEqual([]);
  });

  it("finds every deposit one Cardano transaction made", async () => {
    const [one, two] = node.chain.deposits as [any, any];
    for (const row of [one, two, node.chain.depositStatus[one.eventId]!, node.chain.depositStatus[two.eventId]!]) row.cardanoTxHash = "cd".repeat(32);
    const { hits } = (await get(`/api/search?q=${"cd".repeat(32)}`)).body;
    expect(hits).toMatchObject([
      { kind: "deposit", eventId: one.eventId },
      { kind: "deposit", eventId: two.eventId },
    ]);
  });
});

describe("the node", () => {
  it("is asked again, not taken for an empty chain, until it has answered once", async () => {
    const { Chain } = await import("../src/public/chain.js");
    const { NodeClient } = await import("../src/public/nodeClient.js");
    const chain = new Chain(new NodeClient(node.url));
    node.refuse = 503;
    await expect(chain.current()).rejects.toThrow();
    await expect(chain.current()).rejects.toThrow();
    node.refuse = null;
    expect((await chain.current()).blocks).toHaveLength(original.blocks.length);
  });

  it("is not asked again for the blocks a failed first reading already had", async () => {
    const { Chain } = await import("../src/public/chain.js");
    const { NodeClient } = await import("../src/public/nodeClient.js");
    const parents = Array.from({ length: 250 }, (_, i) => i.toString(16).padStart(56, "0"));
    for (const headerHash of parents) extend(headerHash);
    let failing = true;
    const chain = new Chain(
      new NodeClient(node.url, {
        fetch: async (url, init) => {
          if (failing && String(url).includes("cursor=200")) throw new Error("reset");
          return fetch(url, init);
        },
      }),
    );
    await expect(chain.current()).rejects.toThrow();
    failing = false;
    node.reads = [];
    expect((await chain.current()).blocks.map((row) => row.headerHash)).toEqual(node.chain.blocks.map((row) => row.headerHash).reverse());
    expect(node.reads.filter((path) => path.includes("cursor=100"))).toEqual([]);
  });

  it("is described by the network, metrics and source routes", async () => {
    const network = await ok("/api/network", contracts.decodeNetwork);
    expect(network).toMatchObject({
      blocks: original.blocks.length,
      transactions: original.txs.filter((row) => !row.forced).length,
      forcedTransactions: original.forced.length,
      node: { ready: true },
    });
    await ok("/api/metrics", contracts.decodeMetrics);
    await ok("/api/source", contracts.decodeDeploymentContext);
    expect((await get("/readyz")).status).toBe(200);
  });

  it("can stop answering without taking the pages read before with it", async () => {
    await ok("/api/blocks/1", contracts.decodeBlocksPage);
    node.refuse = 503;
    vi.setSystemTime(Date.now() + 10_000);
    await ok("/api/blocks/1", contracts.decodeBlocksPage);
    expect((await get("/api/source")).body.freshness.state).toBe("stale");
    vi.setSystemTime(Date.now() + 11 * 60_000);
    expect(await ok("/api/network", contracts.decodeNetwork)).toMatchObject({ node: { ready: false }, blocks: original.blocks.length });
    expect((await get("/readyz")).status).toBe(503);
    expect((await get(`/api/transaction?tx_hash=${"34".repeat(32)}`)).status).toBe(503);
  });

  it("can stop responding without holding up the pages read before", async () => {
    await ok("/api/blocks/1", contracts.decodeBlocksPage);
    node.hang = true;
    vi.setSystemTime(Date.now() + 10_000);
    const started = performance.now();
    await ok("/api/blocks/1", contracts.decodeBlocksPage);
    expect(performance.now() - started).toBeLessThan(3_000);
  });

  it("is not asked again for what a block fixed", async () => {
    const pages = [`/api/transaction?tx_hash=${original.txs[0]!.txId}`, "/api/transactions/1", "/api/transactions/2"];
    for (const path of pages) await get(path);
    vi.setSystemTime(Date.now() + 60_000);
    node.reads = [];
    for (const path of pages) await get(path);
    const bodies = node.reads.filter((path) => /^\/tx\?|^\/txs\?.*header_hash/.test(path));
    expect(bodies).toEqual([]);
  });

  it("must follow the deployment the manifest names", async () => {
    node.chain.protocolInfo.hubOraclePolicyId = "00".repeat(28);
    expect((await get("/readyz")).status).toBe(503);
  });
});

it("has no route for what a node cannot answer", async () => {
  const { paths } = (await get("/api/openapi.json")).body;
  for (const path of ["/api/state-queue", "/api/assets", "/api/asset", "/api/l1/activity/{page}"]) {
    expect(paths).not.toHaveProperty([path]);
  }
  expect(paths).toHaveProperty(["/api/address"]);
  expect((await get("/api/assets")).status).toBe(404);
});
