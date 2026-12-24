import { setTimeout as delay } from "node:timers/promises";
import type { HeadLevel, NodeBlock, NodeClient, NodeListedTx, NodeTx } from "./nodeClient";

/**
 * The chain as this process last read it: every committed block's summary, and
 * the transactions no block carries yet.
 *
 * The node lists blocks newest first behind an opaque cursor. A numbered page,
 * a total and an hourly chart all need positions, so the summaries
 * are walked once when the process starts and kept, about 300 bytes a block. After
 * that a refresh reads from the tip to the first block already held, which is
 * one request when nothing or little happened. Blocks past that point left the
 * chain and are dropped.
 */

export type ChainBlock = {
  headerHash: string;
  /** The Cardano transaction that committed it, when the node knew it. */
  cardanoTxHash: string | null;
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
/** How long a request waits for a newer reading before it takes the held one. */
const REFRESH_WAIT_MS = 1_000;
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
  /** The blocks read so far, newest first. A failed read leaves them, so the
   * next one goes on from there instead of from the tip. */
  private walked: { fresh: NodeBlock[]; cursor: string | null } = { fresh: [], cursor: null };
  pending: NodeTx[] = [];
  /** More wait than were read, so `pending.length` is a floor. */
  pendingCapped = false;
  /** Since when something has waited that the tip does not carry, or null. The
   * node gives no acceptance times, so this is never too early but may be late. */
  pendingSince: number | null = null;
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
    const held = this.readAt > 0;
    if (!held || Date.now() - this.attemptedAt >= REFRESH_MS) {
      this.refreshing ??= this.refresh().finally(() => {
        this.attemptedAt = Date.now();
        this.refreshing = null;
      });
    }
    if (!held) await this.refreshing;
    else if (this.refreshing !== null) await Promise.race([this.refreshing.catch(noop), delay(REFRESH_WAIT_MS)]);
    return this;
  }

  private async refresh(): Promise<void> {
    try {
      // The rest of a walk that failed is older than the levels read below.
      if (this.walked.cursor !== null) this.place(await this.walk());
      // Levels first: a block that lands between these reads is then newer
      // than every level, not a level pointing past the list.
      const levels = await Promise.all(LEVELS.map((head) => this.node.blocks({ limit: 1, head })));
      const held = await this.walk();
      // Placed after the waiting list is read, because requests are answered
      // meanwhile and must not see a transaction both waiting and in a block.
      const { rows, capped } = await this.readWaiting().finally(() => {
        this.place(held);
        LEVELS.forEach((level, i) => {
          this.reached[level] = this.position(levels[i]!.blocks[0]?.headerHash) ?? -1;
        });
      });
      // One in a block that landed after the walk still waits, as far as the
      // lists here can show.
      this.pending = rows.filter((tx) => !tx.forced && this.position(tx.headerHash) === undefined);
      this.pendingCapped = capped;
      this.readAt = Date.now();
      this.pendingSince =
        this.pending.length === 0 ? null : Math.max(this.pendingSince ?? this.readAt, this.tip?.end ?? 0);
      this.stale = false;
    } catch (error) {
      this.stale = true;
      throw error;
    }
  }

  /** Reads from the tip to the first block already held, and says which that
   * is; -1 when none is. */
  private async walk(): Promise<number> {
    const { walked } = this;
    do {
      const page = await this.node.blocks({ limit: PAGE, cursor: walked.cursor });
      const known = page.blocks.findIndex((block) => this.positions.has(block.headerHash));
      if (known !== -1) {
        walked.fresh.push(...page.blocks.slice(0, known));
        walked.cursor = null;
        return this.positions.get(page.blocks[known]!.headerHash)!;
      }
      walked.fresh.push(...page.blocks);
      walked.cursor = page.nextCursor;
    } while (walked.cursor !== null);
    return -1;
  }

  /** Puts the walked blocks after the held one they follow, in place of what
   * was there. */
  private place(held: number): void {
    const { fresh } = this.walked;
    this.walked = { fresh: [], cursor: null };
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
        cardanoTxHash: block.cardanoTxHash,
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

  /** The newest transactions, down to the first one in a block. */
  private async readWaiting(): Promise<{ rows: NodeListedTx[]; capped: boolean }> {
    const rows: NodeListedTx[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < MAX_PENDING_PAGES; i += 1) {
      const page: Awaited<ReturnType<NodeClient["txs"]>> = await this.node.txs({ limit: PAGE, cursor });
      this.onBodies(page.txs);
      rows.push(...page.txs);
      cursor = page.txs.at(-1)?.headerHash === null ? page.nextCursor : null;
      if (cursor === null) break;
    }
    return { rows, capped: cursor !== null };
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
