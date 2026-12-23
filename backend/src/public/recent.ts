/** How long an answer serves the viewers of one page and its neighbours. */
const KEEP_MS = 15_000;
const MAX_HELD = 500;

/**
 * Answers held briefly by key, so many viewers of one block cost the node one
 * read. The promise is held, so viewers who arrive during the read share it.
 */
export class Recent {
  private readonly held = new Map<string, { until: number; value: Promise<unknown> }>();

  get<T>(key: string, read: () => Promise<T>): Promise<T> {
    const hit = this.held.get(key);
    if (hit !== undefined && hit.until > Date.now()) return hit.value as Promise<T>;
    const value = read();
    // Deleted first, so the oldest entry is always the first.
    this.held.delete(key);
    this.held.set(key, { until: Date.now() + KEEP_MS, value });
    if (this.held.size > MAX_HELD) this.held.delete(this.held.keys().next().value!);
    value.catch(() => {
      if (this.held.get(key)?.value === value) this.held.delete(key);
    });
    return value;
  }
}
