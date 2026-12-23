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
    waiting.headerHash = null;
    waiting.blockTime = null;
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
    expect(block.rows.map((row) => row.tx_id)).toEqual(original.details[withTxs.headerHash]!.hashes);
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
    const { hashes } = original.details[withTxs.headerHash]!;
    node.chain.details[headerHash]!.hashes = hashes;
    await ok("/api/blocks/1", contracts.decodeBlocksPage);

    const block = node.chain.blocks.shift()!;
    expect((await get(`/api/block?header_hash=${headerHash}`)).status).toBe(503);
    node.chain.blocks.unshift(block);
    const { rows } = await ok(`/api/block?header_hash=${headerHash}`, contracts.decodeBlockResponse);
    expect(rows.map((row) => row.tx_id)).toEqual(hashes);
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

describe("search", () => {
  it("finds each kind of record by its complete identifier", async () => {
    const hits = async (q: string) => (await get(`/api/search?q=${q}`)).body.hits;
    const [block, tx, deposit] = [original.blocks[0]!, original.txs[0]!, original.deposits[0]!];
    expect(await hits(block.headerHash)).toMatchObject([{ kind: "block", headerHash: block.headerHash }]);
    expect(await hits(tx.txId)).toMatchObject([{ kind: "transaction", headerHash: tx.headerHash }]);
    expect(await hits(deposit.cardanoTxHash)).toMatchObject([{ kind: "deposit", eventId: deposit.eventId }]);
    expect(await hits(original.address.address)).toMatchObject([{ kind: "address" }]);
    expect(await hits("12".repeat(32))).toEqual([]);
  });
});

describe("the node", () => {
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
    expect((await get("/readyz")).status).toBe(503);
    expect((await get(`/api/transaction?tx_hash=${"34".repeat(32)}`)).status).toBe(503);
  });

  it("is not asked again for what a block fixed", async () => {
    const pages = [`/api/transaction?tx_hash=${original.txs[0]!.txId}`, "/api/transactions/1", "/api/transactions/2"];
    for (const path of pages) await get(path);
    vi.setSystemTime(Date.now() + 60_000);
    node.reads = [];
    for (const path of pages) await get(path);
    const bodies = node.reads.filter((path) => /^\/(tx|block)\?/.test(path) && !path.includes(original.txs[0]!.headerHash));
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
