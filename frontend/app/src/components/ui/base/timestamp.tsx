"use client";

import { useSyncExternalStore } from "react";
import { cn, formatTimestamp, relativeTime } from "../../../lib/format";

/** Shared 30 s ticker so every Timestamp re-renders together. */
const listeners = new Set<() => void>();
let now = Date.now();
let timer: ReturnType<typeof setInterval> | null = null;

const subscribe = (l: () => void): (() => void) => {
  listeners.add(l);
  timer ??= setInterval(() => {
    now = Date.now();
    listeners.forEach((fn) => fn());
  }, 30_000);
  return () => {
    listeners.delete(l);
    if (listeners.size === 0 && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
};

const getNow = () => now;
const getServerNow = () => 0;

export function Timestamp({
  iso,
  exact: showExact = false,
  wrap = false,
  stacked = false,
  className,
}: {
  /** Null where the source has no time for the record. */
  iso: string | null;
  /** Show the absolute instant beside the relative one. Every reference
   * explorer does this on detail pages, where there is room for it and where a
   * reader wants the moment rather than the distance. Lists stay relative. */
  exact?: boolean;
  /** Allow long absolute timestamps to wrap in compact rows before hydration. */
  wrap?: boolean;
  /** Relative time on one line and the exact instant on the next, for a
   * record header's figure. Takes the figure's own type on the first line. */
  stacked?: boolean;
  className?: string;
}) {
  const nowMs = useSyncExternalStore(subscribe, getNow, getServerNow);
  if (iso === null) return <span className="text-text-3">—</span>;
  const exact = formatTimestamp(iso);
  const relative = nowMs === 0 ? exact : relativeTime(iso, nowMs);
  // No `title`: hover reached neither touch nor keyboard. The absolute instant
  // is either rendered beside the relative one or read out by assistive tech.
  if (stacked) {
    return (
      <time dateTime={iso} className={cn("block min-w-0", className)}>
        <span aria-hidden className="block">
          {relative}
        </span>
        {relative !== exact ? (
          <span aria-hidden className="mt-1 block mg-micro font-normal text-text-3">
            {exact}
          </span>
        ) : null}
        <span className="sr-only">{exact}</span>
      </time>
    );
  }
  return (
    <time
      dateTime={iso}
      className={cn(
        "inline-block mg-caption text-text-3 tabular-nums",
        wrap ? "max-w-full whitespace-normal break-words" : "whitespace-nowrap",
        showExact || wrap ? "min-w-0" : "min-w-[7.5ch]",
        className,
      )}
    >
      <span aria-hidden>{relative}</span>
      {showExact && relative !== exact ? (
        <span aria-hidden className="text-text-3">
          {" · "}
          {exact}
        </span>
      ) : null}
      <span className="sr-only">{exact}</span>
    </time>
  );
}
