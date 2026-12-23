import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterAll, beforeAll, expect, it } from "vitest";
import { loadManifest } from "../src/db/manifest.js";
import { readChain, startStandInNode } from "./helpers/standInNode.mjs";

/**
 * The public source boots in a process given no database setting at all, and
 * serves without opening a connection to anything but the node.
 */

const backend = new URL("..", import.meta.url).pathname;

let child: ChildProcess;
let node: Awaited<ReturnType<typeof startStandInNode>>;
let base = "";
let connections = "";

const freePort = () =>
  new Promise<number>((resolve) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });

beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), "public-boot-"));
  const manifestPath = join(dir, "manifest.json");
  writeFileSync(
    manifestPath,
    gunzipSync(readFileSync(new URL("./fixtures/manifest-v1-f4cf28ca1-preprod-testing.json.gz", import.meta.url))),
  );
  const chain = readChain();
  chain.protocolInfo.hubOraclePolicyId = loadManifest(manifestPath).entries.find((entry) => entry.entryName === "hubOracleMint")!.scriptHash;
  node = await startStandInNode(chain);
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  connections = join(dir, "connections.txt");
  writeFileSync(connections, "");

  // Only what the public source reads: no POSTGRES_* of any kind.
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    NODE_OPTIONS: `-r ${join(backend, "test/helpers/recordConnections.cjs")}`,
    RECORD_CONNECTIONS: connections,
    EXPLORER_DOTENV: "off",
    L2_SOURCE: "public",
    MIDGARD_NODE_URL: node.url,
    MIDGARD_MANIFEST_PATH: manifestPath,
    BACKEND_PORT: String(port),
    LOG_LOCATION: join(dir, "logs"),
    RECENT_BLOCKS_LIMIT: "10",
    RECENT_TRANSACTIONS_LIMIT: "10",
    TRANSACTIONS_PER_PAGE: "25",
    BLOCKS_PER_PAGE: "25",
  };
  child = spawn(join(backend, "node_modules/.bin/ts-node"), ["--transpile-only", "src/index.ts"], { cwd: backend, env, stdio: "pipe" });
  let output = "";
  child.stdout?.on("data", (d) => (output += d));
  child.stderr?.on("data", (d) => (output += d));
  for (let i = 0; i < 300; i += 1) {
    if (child.exitCode !== null) throw new Error(`the server exited: ${output}`);
    try {
      if ((await fetch(`${base}/healthz`)).ok) return;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`the server never answered: ${output}`);
}, 60_000);

afterAll(async () => {
  child?.kill("SIGKILL");
  await node?.stop();
});

it("serves with no database setting, and dials nothing but the node", async () => {
  const block = node.chain.blocks[0]!.headerHash;
  for (const path of ["/healthz", "/readyz", "/api/source", "/api/blocks/1", `/api/block?header_hash=${block}`]) {
    expect((await fetch(base + path)).status, path).toBe(200);
  }
  const dialed = readFileSync(connections, "utf8").split("\n").filter(Boolean);
  expect(dialed.length).toBeGreaterThan(0);
  expect(dialed.filter((c) => !node.url.endsWith(`:${c.split(":").at(-1)}`))).toEqual([]);
});
