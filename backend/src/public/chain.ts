import type { HeadLevel, NodeBlock, NodeClient, NodeTx } from "./nodeClient";

/**
 * The chain as this process last read it: every committed block's summary, and
 * the transactions no block carries yet.
 *
 * The node lists blocks newest first behind an opaque cursor. A numbered page,
 * a total and an hourly chart all need positions, so the summaries
 * are walked once at the first use and kept, about 200 bytes a block. After
 * that a refresh reads from the tip to the first block already held, which is
 * one request when nothing or little happened. Blocks past that point left the
 * chain and are dropped.
 */

export type ChainBlock = {
  headerHash: string;
  start: number;
  end: number;
  txs: number;
  deposits: number;
  withdrawals: number;
  forced: number;
  /** How many of each all blocks up to this one carry. */
  txsThrough: number;
  depositsThrough: number;
  withdrawalsThrough: number;
  forcedThrough: number;
};

/** How long a reading serves before the next request asks the node again. */
const REFRESH_MS = 4_000;
const PAGE = 100;
/** The pending list is read this deep. Past it the newest are shown and the
 * rest appear when a block carries them. */
const MAX_PENDING_PAGES = 5;
const LEVELS = ["safe", "merged", "final"] as const;

const noop = () => {};

export class Chain {
  /** Oldest first. A position is not a block number: a node that joined from
   * a snapshot lists no block before it. */
  readonly blocks: ChainBlock[] = [];
  private readonly positions = new Map<string, number>();
  /** The newest position at or beyond each level; -1 when none is. */
  private readonly reached = { safe: -1, merged: -1, final: -1 };
  pending: NodeTx[] = [];
  /** More wait than were read, so `pending.length` is a floor. */
  pendingCapped = false;
  /** When the node last answered, and whether the latest attempt failed. */
  readAt = 0;
  stale = false;
  private attemptedAt = 0;
  private refreshing: Promise<void> | null = null;

  constructor(
    private readonly node: NodeClient,
    /** Told of every body a refresh happened to read. */
    private readonly onBodies: (txs: NodeTx[]) => void = noop,
  ) {}

  /** The chain, at most `REFRESH_MS` old. While the node does not answer, what
   * it last said keeps serving and `stale` is true. */
  async current(): Promise<Chain> {
    if (Date.now() - this.attemptedAt >= REFRESH_MS) {
      this.refreshing ??= this.refresh().finally(() => {
        this.attemptedAt = Date.now();
        this.refreshing = null;
      });
    }
    if (this.refreshing !== null) {
      try {
        await this.refreshing;
      } catch (error) {
        if (this.readAt === 0) throw error;
      }
    }
    return this;
  }

  private async refresh(): Promise<void> {
    try {
      // Levels first: a block that lands between these reads is then newer
      // than every level, not a level pointing past the list.
      const levels = await Promise.all(LEVELS.map((head) => this.node.blocks({ limit: 1, head })));
      await this.readBlocks();
      LEVELS.forEach((level, i) => {
        this.reached[level] = this.position(levels[i]!.blocks[0]?.headerHash) ?? -1;
      });
      await this.readPending();
      this.readAt = Date.now();
      this.stale = false;
    } catch (error) {
      this.stale = true;
      throw error;
    }
  }

  private async readBlocks(): Promise<void> {
    const fresh: NodeBlock[] = [];
    let held = -1;
    let cursor: string | null = null;
    walk: do {
      const page: Awaited<ReturnType<NodeClient["blocks"]>> = await this.node.blocks({ limit: PAGE, cursor });
      for (const block of page.blocks) {
        const at = this.positions.get(block.headerHash);
        if (at !== undefined) {
          held = at;
          break walk;
        }
        fresh.push(block);
      }
      cursor = page.nextCursor;
    } while (cursor !== null);

    // A rollback between two pages would splice two branches together.
    fresh.forEach((block, i) => {
      const parent = fresh[i + 1]?.headerHash ?? this.blocks[held]?.headerHash;
      if (parent !== undefined && block.parentHash !== parent) {
        throw new Error("the chain changed while it was being read");
      }
    });

    for (const dropped of this.blocks.splice(held + 1)) this.positions.delete(dropped.headerHash);
    for (const block of fresh.reverse()) {
      const before = this.blocks.at(-1);
      this.positions.set(block.headerHash, this.blocks.length);
      this.blocks.push({
        headerHash: block.headerHash,
        start: Date.parse(block.blockStartTime),
        end: Date.parse(block.blockEndTime),
        txs: block.l2TransactionCount,
        deposits: block.depositCount,
        withdrawals: block.withdrawalCount,
        forced: block.forcedTransactionCount,
        txsThrough: (before?.txsThrough ?? 0) + block.l2TransactionCount,
        depositsThrough: (before?.depositsThrough ?? 0) + block.depositCount,
        withdrawalsThrough: (before?.withdrawalsThrough ?? 0) + block.withdrawalCount,
        forcedThrough: (before?.forcedThrough ?? 0) + block.forcedTransactionCount,
      });
    }
  }

  private async readPending(): Promise<void> {
    const pending: NodeTx[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < MAX_PENDING_PAGES; i += 1) {
      const page: Awaited<ReturnType<NodeClient["txs"]>> = await this.node.txs({ limit: PAGE, cursor });
      this.onBodies(page.txs);
      const waiting = page.txs.filter((tx) => tx.headerHash === null);
      pending.push(...waiting);
      cursor = waiting.length < page.txs.length ? null : page.nextCursor;
      if (cursor === null) break;
    }
    this.pending = pending;
    this.pendingCapped = cursor !== null;
  }

  position(headerHash: string | null | undefined): number | undefined {
    return headerHash == null ? undefined : this.positions.get(headerHash);
  }

  level(position: number): HeadLevel {
    if (position <= this.reached.final) return "final";
    if (position <= this.reached.merged) return "merged";
    return position <= this.reached.safe ? "safe" : "landed";
  }

  /** The newest block at a level or beyond it, or -1. */
  newest(level: Exclude<HeadLevel, "soft">): number {
    return level === "landed" ? this.blocks.length - 1 : this.reached[level];
  }

  get tip(): ChainBlock | undefined {
    return this.blocks.at(-1);
  }

  /** `count` members of a kind, newest block first, from `skip` on, as spans of
   * each block's own list. `through` is that kind's running total. */
  spans(through: "txsThrough" | "forcedThrough", skip: number, count: number): Array<{ block: ChainBlock; from: number; to: number }> {
    const spans: Array<{ block: ChainBlock; from: number; to: number }> = [];
    const target = (this.tip?.[through] ?? 0) - skip;
    if (target <= 0) return spans;
    // The first block whose running total reaches the target holds it.
    let low = 0;
    let high = this.blocks.length - 1;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (this.blocks[mid]![through] >= target) high = mid;
      else low = mid + 1;
    }
    let left = count;
    let from = this.blocks[low]![through] - target;
    for (let at = low; at >= 0 && left > 0; at -= 1) {
      const block = this.blocks[at]!;
      const size = block[through] - (this.blocks[at - 1]?.[through] ?? 0);
      const to = Math.min(size, from + left);
      if (to > from) spans.push({ block, from, to });
      left -= Math.max(0, to - from);
      from = 0;
    }
    return spans;
  }
}
