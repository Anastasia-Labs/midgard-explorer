import type { Chain, ChainBlock } from "./chain";
import type { NodeClient, NodeTx } from "./nodeClient";

/**
 * Transaction bodies and the order of each block's transactions, both
 * immutable once a block carries them, so each is read from the node once and
 * kept within a budget.
 */

/** Hex characters of transaction bodies held, one byte each. */
const BODY_BUDGET = 64 * 1024 * 1024;
/** Transaction ids held for block ordering. */
const ORDER_BUDGET = 200_000;
/** Transaction ids whose deposit outputs are held. */
const DEPOSITS_HELD = 10_000;

type DepositOutput = { address: string; output: Uint8Array };

/** A deposit is named by a Cardano output reference, and its L2 output takes
 * the same one, so either gives the other. This is the event's encoding of it. */
const depositEventId = (txId: string, index: number): string => {
  const hex = (value: number, bytes: number) => value.toString(16).padStart(bytes * 2, "0");
  const tail = index < 24 ? hex(index, 1) : index < 256 ? `18${hex(index, 1)}` : `19${hex(index, 2)}`;
  return `d8799f5820${txId}${tail}ff`;
};

export class Transactions {
  private readonly bodies = new Map<string, NodeTx>();
  private bodyChars = 0;
  private readonly orders = new Map<string, { ids: string[]; cursor: string | null }>();
  private orderIds = 0;
  /** Deposit outputs by the transaction id and index they are spent under. */
  private readonly deposits = new Map<string, Map<number, DepositOutput>>();
  private readonly reading = new Map<string, Promise<unknown>>();

  constructor(private readonly node: NodeClient) {}

  /** One read at a time for one key: viewers of one page share it. */
  private once<T>(key: string, work: () => Promise<T>): Promise<T> {
    const running = this.reading.get(key) as Promise<T> | undefined;
    if (running !== undefined) return running;
    const started = work().finally(() => this.reading.delete(key));
    this.reading.set(key, started);
    return started;
  }

  readonly keep = (txs: readonly NodeTx[]): void => {
    for (const tx of txs) {
      this.forget(tx.txId);
      this.bodies.set(tx.txId, tx);
      this.bodyChars += tx.tx.length;
    }
    for (const id of this.bodies.keys()) {
      if (this.bodyChars <= BODY_BUDGET) break;
      this.forget(id);
    }
  };

  private forget(id: string): void {
    this.bodyChars -= this.bodies.get(id)?.tx.length ?? 0;
    this.bodies.delete(id);
  }

  private read(id: string): ReturnType<NodeClient["tx"]> {
    return this.once(`tx:${id}`, async () => {
      const found = await this.node.tx(id);
      if (found?.tx != null) this.keep([{ ...found, tx: found.tx }]);
      return found;
    });
  }

  /** A transaction and the block that carries it, or null when the node has
   * none. A held one is read again while no block on the chain carries it. */
  async find(id: string, chain: Chain): ReturnType<NodeClient["tx"]> {
    const held = this.bodies.get(id);
    return held !== undefined && chain.position(held.headerHash) !== undefined ? held : this.read(id);
  }

  /** How the decoder resolves inputs that are no longer in the ledger. One the
   * node does not answer for stays unresolved rather than failing the page. */
  readonly creators = {
    creatingTransactions: (ids: readonly string[]) => this.bodiesOf(ids),
    depositOutput: (ref: { txId: string; index: number }) => this.depositOutput(ref),
  };

  private async bodiesOf(ids: readonly string[]): Promise<Map<string, Buffer>> {
    const found = new Map<string, Buffer>();
    await Promise.all(
      ids.map(async (id) => {
        // A deposit creates an output without a transaction.
        if (this.deposits.has(id)) return;
        const tx = (this.bodies.get(id) ?? (await this.read(id).catch(() => null)))?.tx;
        if (tx != null) found.set(id, Buffer.from(tx, "hex"));
      }),
    );
    return found;
  }

  private depositOutput({ txId, index }: { txId: string; index: number }): Promise<DepositOutput | null> {
    const event_id = depositEventId(txId, index);
    return this.once(`deposit:${event_id}`, async () => {
      const held = this.deposits.get(txId);
      if (held?.has(index)) return held.get(index)!;
      const deposit = await this.node.event("deposit", { event_id });
      if (deposit?.ledgerOutput == null || deposit.ledgerAddress == null) return null;
      const output = { address: deposit.ledgerAddress, output: Buffer.from(deposit.ledgerOutput, "hex") };
      this.deposits.set(txId, (held ?? new Map()).set(index, output));
      if (this.deposits.size > DEPOSITS_HELD) this.deposits.delete(this.deposits.keys().next().value!);
      return output;
    }).catch(() => null);
  }

  /** The ids at positions `from` to `to` of a block's own order. */
  private async idsIn(block: ChainBlock, from: number, to: number): Promise<string[]> {
    const { headerHash } = block;
    let order = this.orders.get(headerHash);
    while (order === undefined || (order.ids.length < to && order.cursor !== null)) {
      const held: { ids: string[]; cursor: string | null } = order ?? { ids: [], cursor: null };
      order = await this.once(`order:${headerHash}`, async () => {
        const page = await this.node.block(headerHash, held.cursor);
        const next = { ids: [...held.ids, ...page.hashes], cursor: page.nextCursor };
        this.orderIds += next.ids.length - (this.orders.get(headerHash)?.ids.length ?? 0);
        this.orders.delete(headerHash);
        this.orders.set(headerHash, next);
        for (const [hash, old] of this.orders) {
          if (this.orderIds <= ORDER_BUDGET) break;
          this.orderIds -= old.ids.length;
          this.orders.delete(hash);
        }
        return next;
      });
    }
    return order.ids.slice(from, to);
  }

  /** The transactions at those positions, with their bodies. */
  async bodiesIn(block: ChainBlock, from: number, to: number): Promise<Array<{ txId: string; tx: string | null }>> {
    const ids = await this.idsIn(block, from, to);
    const missing = ids.filter((id) => !this.bodies.has(id));
    // One read returns up to 100 of a block's bodies, against one read each.
    // It lists the forced transactions the block applied among them.
    if (missing.length > 1 && block.txs + block.forced <= 100) {
      await this.once(`block:${block.headerHash}`, async () => {
        this.keep((await this.node.txs({ limit: 100, header_hash: block.headerHash })).txs);
      });
    }
    return Promise.all(ids.map(async (txId) => ({ txId, tx: (this.bodies.get(txId) ?? (await this.read(txId)))?.tx ?? null })));
  }
}
