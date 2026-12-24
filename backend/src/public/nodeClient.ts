import { cached } from "../server/cache";

/**
 * The public source's reads from a Midgard node's public HTTP API.
 *
 * The node limits reads per client address (30 a second), and every viewer of
 * a deployed explorer shares this process's address, so requests are paced
 * below that limit here rather than left to be refused there. Each request is
 * also bounded: at most `maxInFlight` at once, a timeout covering the wait and
 * the read, and a byte cap on the body. A refusal arrives as a typed error
 * carrying the node's Retry-After, never as an empty result.
 */

export type UpstreamReason = "unavailable" | "rate_limited" | "busy" | "too_large" | "invalid";

export class UpstreamError extends Error {
  readonly reason: UpstreamReason;
  readonly status: number | null;
  readonly retryAfterSeconds: number | null;
  constructor(reason: UpstreamReason, message: string, status: number | null = null, retryAfterSeconds: number | null = null) {
    super(message);
    this.name = "UpstreamError";
    this.reason = reason;
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** How far a record has come: built by an operator, on Cardano, past the
 * rollback horizon, merged into the confirmed state, or beyond reversal. */
export type HeadLevel = "soft" | "landed" | "safe" | "merged" | "final";

/** What the node says of a block it listed and now answers nothing for. */
export const unknownBlock = (headerHash: string) =>
  new UpstreamError("unavailable", `the node does not know block ${headerHash}, which it listed`, 404);

type Page<K extends string, Row> = { [key in K]: Row[] } & { nextCursor: string | null };

export type NodeBlock = {
  headerHash: string;
  parentHash: string;
  blockStartTime: string;
  blockEndTime: string;
  l2TransactionCount: number;
  depositCount: number;
  withdrawalCount: number;
  forcedTransactionCount: number;
  headLevel: HeadLevel;
  /** The Cardano transaction that committed the block, when the node has it. */
  cardanoTxHash: string | null;
  utxosRoot: string;
  depositsRoot: string;
  withdrawalsRoot: string;
  forcedTransactionsRoot: string;
};

/** A transaction body and where it is. A null header is a transaction an
 * operator accepted that no block carries yet. */
export type NodeTx = {
  txId: string;
  tx: string;
  headerHash: string | null;
  blockTime: string | null;
};

/** One of a list, which has a block's applied forced transactions among the
 * others. A block counts and lists those apart. */
export type NodeListedTx = NodeTx & { forced: boolean };

type NodeAssets = Record<string, string> | null;

export type NodeEvent = {
  eventId: string;
  owner: string | null;
  inclusionTime: string | null;
  cardanoTxHash: string | null;
  headerHash: string | null;
  blockTime: string | null;
  status: string;
  assets: NodeAssets;
};
export type NodeDeposit = NodeEvent;
export type NodeWithdrawal = NodeEvent & { validity: string | null; l2OutRef: string | null; l1Address: string | null };

/** What one deposit or withdrawal lookup answers, as far as it is used here. */
export type NodeEventDetail = {
  eventId: string;
  status: string;
  inclusionTime: string | null;
  cardanoTxHash: string | null;
  /** The block that carries it: named by the first for a withdrawal and by the
   * second for a deposit. */
  headerHash?: string | null;
  projectedHeaderHash?: string | null;
  validity?: string | null;
  /** A deposit's L2 output. */
  ledgerOutput?: string | null;
  ledgerAddress?: string | null;
};

export type NodeForcedTransaction = {
  orderId: string;
  txId: string;
  verdict: "applied" | "rejected";
  reason: string | null;
  cardanoTxHash: string | null;
  headerHash: string;
  blockTime: string;
  headLevel: HeadLevel;
};

export type NodeTxStatus = {
  txId: string;
  status: "committed" | "accepted" | "rejected";
  reasonCode?: string | null;
  reasonDetail?: string | null;
  /** The block that rejected a forced transaction. */
  headerHash?: string | null;
};

export type NodeSync = {
  status: string;
  softHead: { current: boolean; headAgeMs: number | null } | null;
  head: { headerHash: string; headLevel: HeadLevel } | null;
  reasons?: string[];
};

export type NodeProtocol = {
  network: string;
  hubOraclePolicyId: string;
  protocolFeeParameters: { minFeeA: string; minFeeB: string };
  timing: { blockMaturityMs: number; eventWaitMs: number };
};

export type NodeClientOptions = {
  timeoutMs?: number;
  maxBytes?: number;
  maxInFlight?: number;
  readsPerSecond?: number;
  fetch?: typeof fetch;
};

/** Requests that may leave at once before pacing starts. With 20 a second
 * after it, no one-second window holds more than 30. */
const BURST = 10;
/** How long an answer serves the viewers of one page and its neighbours. */
const HELD_MS = 15_000;

const query = (params: Record<string, string | number | null | undefined>): string => {
  const set = Object.entries(params).filter(([, v]) => v !== undefined && v !== null);
  return set.length === 0 ? "" : `?${new URLSearchParams(set.map(([k, v]) => [k, String(v)]))}`;
};

export class NodeClient {
  private readonly base: string;
  private readonly timeoutMs: number;
  private readonly maxBytes: number;
  private readonly maxInFlight: number;
  private readonly spacingMs: number;
  private readonly fetchImpl: typeof fetch;
  private inFlight = 0;
  private readonly waiting: Array<() => void> = [];
  /** When the next request may leave if no burst allowance were left. */
  private paceAt = 0;

  constructor(baseUrl: string, options: NodeClientOptions = {}) {
    this.base = baseUrl.replace(/\/+$/, "");
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.maxBytes = options.maxBytes ?? 16 * 1024 * 1024;
    this.maxInFlight = options.maxInFlight ?? 8;
    this.spacingMs = 1_000 / (options.readsPerSecond ?? 20);
    this.fetchImpl = options.fetch ?? fetch;
  }

  private async slot(signal: AbortSignal): Promise<() => void> {
    return new Promise((resolve, reject) => {
      const abort = () => {
        const index = this.waiting.indexOf(take);
        if (index !== -1) this.waiting.splice(index, 1);
        reject(new UpstreamError("unavailable", "timed out waiting for a node request slot"));
      };
      const take = () => {
        signal.removeEventListener("abort", abort);
        if (signal.aborted) {
          abort();
          this.waiting.shift()?.();
          return;
        }
        // Reserve the slot before waking the caller so a new request cannot
        // jump ahead of a queued one and exceed the concurrency bound.
        this.inFlight += 1;
        resolve(() => {
          this.inFlight -= 1;
          this.waiting.shift()?.();
        });
      };
      if (signal.aborted) return abort();
      if (this.inFlight < this.maxInFlight) return take();
      this.waiting.push(take);
      signal.addEventListener("abort", abort, { once: true });
    });
  }

  /** Holds a request until sending it keeps this process under the pace. */
  private async pace(): Promise<void> {
    const now = Date.now();
    this.paceAt = Math.max(this.paceAt, now) + this.spacingMs;
    const wait = this.paceAt - now - BURST * this.spacingMs;
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  }

  /** One bounded request. 404 and 410 are answers: no such record, or one whose
   * body the node no longer keeps. */
  private async request<T>(path: string, post?: unknown): Promise<{ status: 200 | 404 | 410; body: T }> {
    const signal = AbortSignal.timeout(this.timeoutMs);
    const release = await this.slot(signal);
    try {
      await this.pace();
      const res = await this.fetchImpl(`${this.base}${path}`, {
        signal,
        ...(post === undefined
          ? { headers: { accept: "application/json" } }
          : {
              method: "POST",
              headers: { accept: "application/json", "content-type": "application/json" },
              body: JSON.stringify(post),
            }),
      });
      if (res.status !== 200 && res.status !== 404 && res.status !== 410) {
        await res.body?.cancel();
        const retryAfter = Number(res.headers.get("retry-after"));
        throw new UpstreamError(
          res.status === 429 ? "rate_limited" : res.status === 503 ? "busy" : "unavailable",
          `the node answered ${res.status} to ${path}`,
          res.status,
          retryAfter > 0 ? retryAfter : null,
        );
      }
      const text = await this.readCapped(res);
      try {
        return { status: res.status, body: JSON.parse(text) as T };
      } catch {
        throw new UpstreamError("invalid", `the node's answer to ${path} is not JSON`, res.status);
      }
    } catch (error) {
      if (error instanceof UpstreamError) throw error;
      const code = (error as { cause?: { code?: string } })?.cause?.code;
      throw new UpstreamError("unavailable", `the node read failed: ${String((error as Error)?.message ?? error)}${code ? ` (${code})` : ""}`);
    } finally {
      release();
    }
  }

  private async readCapped(res: Response): Promise<string> {
    if (res.body === null) return "";
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > this.maxBytes) {
        await reader.cancel();
        throw new UpstreamError("too_large", `the node's answer is over ${this.maxBytes} bytes`, res.status);
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString("utf8");
  }

  /** For a read whose 404 would mean the node lacks the route. */
  private async list<T>(path: string): Promise<T> {
    const { status, body } = await this.request<T>(path);
    if (status !== 200) throw new UpstreamError("invalid", `the node does not serve ${path}`, status);
    return body;
  }

  /** A list page many viewers' reads repeat: one of a block's own lists, or one
   * past the first, which a walk to any deeper page reads again. */
  private listPage<T>(path: string, params: Parameters<typeof query>[0]): Promise<T> {
    const url = `${path}${query(params)}`;
    if (params.cursor == null && params.header_hash === undefined) return this.list(url);
    return cached(`${this.base}${url}`, HELD_MS, () => this.list<T>(url))();
  }

  private async one<T>(path: string): Promise<T | null> {
    const { status, body } = await this.request<T>(path);
    return status === 200 ? body : null;
  }

  protocolInfo(): Promise<NodeProtocol> {
    return this.list("/protocol-info");
  }

  syncStatus(): Promise<NodeSync> {
    return this.list("/sync-status");
  }

  /** Newest first. `head` keeps only blocks at that level or beyond. */
  blocks(params: { limit: number; cursor?: string | null; head?: HeadLevel }): Promise<Page<"blocks", NodeBlock>> {
    return this.list(`/blocks${query(params)}`);
  }

  /** Only blocks the node listed are asked for, so one it does not know is one
   * it cannot answer for now, as while it rebuilds its records. */
  block(headerHash: string): Promise<NodeBlock> {
    const path = `/block${query({ header_hash: headerHash, limit: 1 })}`;
    return cached(`${this.base}${path}`, HELD_MS, async () => {
      const block = await this.one<NodeBlock>(path);
      if (block === null) throw unknownBlock(headerHash);
      return block;
    })();
  }

  /** Newest first, accepted but not yet in a block before everything else. */
  txs(params: { limit: number; cursor?: string | null; address?: string; header_hash?: string }): Promise<Page<"txs", NodeListedTx>> {
    return this.list(`/txs${query(params)}`);
  }

  /** Null when the node knows no such transaction; `tx` is null when it is in
   * a block whose bodies the node no longer keeps. */
  async tx(txId: string): Promise<(Omit<NodeTx, "tx"> & { tx: string | null }) | null> {
    const { status, body } = await this.request<Omit<NodeTx, "txId">>(`/tx${query({ tx_hash: txId })}`);
    if (status === 404) return null;
    return { txId, tx: status === 410 ? null : body.tx, headerHash: body.headerHash, blockTime: body.blockTime };
  }

  txStatus(txId: string): Promise<NodeTxStatus | null> {
    return this.one(`/tx-status${query({ tx_hash: txId })}`);
  }

  utxos(address: string, cursor?: string | null): Promise<Page<"utxos", { outref: string; outputCbor: string }>> {
    return this.listPage("/utxos", { address, limit: 100, cursor });
  }

  /** The outputs among `refs` (`txhash#index`, at most 100) that are unspent. */
  async unspent(refs: string[]): Promise<Array<{ outref: string; outputCbor: string }>> {
    const { status, body } = await this.request<{ utxos: Array<{ outref: string; outputCbor: string }> }>("/utxos?by-outrefs", refs);
    if (status !== 200) throw new UpstreamError("invalid", "the node does not serve outputs by reference", status);
    return body.utxos;
  }

  deposits(params: { limit: number; cursor?: string | null; address?: string; header_hash?: string }): Promise<Page<"deposits", NodeDeposit>> {
    return this.listPage("/deposits", params);
  }

  withdrawals(params: { limit: number; cursor?: string | null; address?: string; header_hash?: string }): Promise<Page<"withdrawals", NodeWithdrawal>> {
    return this.listPage("/withdrawals", params);
  }

  forcedTransactions(params: { limit: number; cursor?: string | null; header_hash: string }): Promise<Page<"forcedTransactions", NodeForcedTransaction>> {
    return this.listPage("/forced-transactions", params);
  }

  /** One deposit or withdrawal, by its event or by its Cardano transaction;
   * null when there is none. Refused with 409 when the Cardano transaction made
   * several. */
  async event(
    kind: "deposit" | "withdrawal",
    by: { event_id: string } | { cardano_tx_hash: string },
  ): Promise<NodeEventDetail | null> {
    try {
      return await this.one(`/${kind}-status${query(by)}`);
    } catch (error) {
      if (error instanceof UpstreamError && error.status === 400) return null;
      throw error;
    }
  }
}

/** The rows a page of one request may be cut from: 20 reads, a second's worth. */
export const MAX_WALK_ROWS = 2_000;

/** Rows of a cursor-paged list, newest first, until there are `enough`, a page
 * has the one `sought`, or the list ends. `ended` says whether it did. */
export async function walk<K extends string, Row>(
  key: K,
  read: (page: { limit: number; cursor: string | null }) => Promise<Page<K, Row>>,
  enough: number,
  sought: (row: Row) => boolean = () => false,
): Promise<{ rows: Row[]; ended: boolean }> {
  const rows: Row[] = [];
  let cursor: string | null = null;
  let page: Page<K, Row>;
  do {
    page = await read({ limit: 100, cursor });
    rows.push(...page[key]);
    cursor = page.nextCursor;
  } while (cursor !== null && rows.length < enough && !page[key].some(sought));
  return { rows, ended: cursor === null };
}
