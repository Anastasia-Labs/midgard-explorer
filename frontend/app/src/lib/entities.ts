import type { IconName } from "../components/ui/base/icons";

/**
 * What each record type is called, which glyph stands for it, and what hue it
 * takes.
 *
 * One registry rather than a choice per page: a type that is a cube in the
 * search results and a square in a table teaches a reader nothing, and the
 * whole value of a type mark is that it becomes recognisable.
 *
 * Three channels, always together: the glyph, the word, and the colour. Colour
 * is never the only one, so the marks survive a colour-blind reader, a
 * greyscale print, and a dark room.
 *
 * Type colour is deliberately not drawn from the status palette. Success,
 * warning and danger mean something here, and a withdrawal is not a warning.
 * Only the hue lives in this file; lightness and chroma come from
 * `--mg-type-l` and `--mg-type-c`, which the theme sets, so every type keeps
 * the same weight and contrast in both themes.
 */

export type EntityKind =
  | "transaction"
  | "block"
  | "address"
  | "asset"
  | "policy"
  | "deposit"
  | "withdrawal"
  | "forcedTransaction"
  | "l1Transaction"
  | "validator";

export type Entity = {
  label: string;
  icon: IconName;
  /** Degrees on the colour wheel. Spaced so neighbours are distinguishable. */
  hue: number;
};

export const ENTITIES = {
  transaction: { label: "Transaction", icon: "transfer", hue: 155 },
  block: { label: "Block", icon: "cube", hue: 265 },
  address: { label: "Address", icon: "wallet", hue: 45 },
  asset: { label: "Asset", icon: "coin", hue: 200 },
  policy: { label: "Policy", icon: "key", hue: 320 },
  deposit: { label: "Deposit", icon: "arrowDownToLine", hue: 120 },
  withdrawal: { label: "Withdrawal", icon: "arrowUpFromLine", hue: 20 },
  forcedTransaction: { label: "Forced transaction", icon: "zap", hue: 355 },
  l1Transaction: { label: "Cardano transaction", icon: "layers", hue: 240 },
  validator: { label: "Validator", icon: "shield", hue: 285 },
} as const satisfies Record<EntityKind, Entity>;

/** Neutral, and named as what it is. Record types arrive from the backend and
 * from search classification, both of which are free to grow; an unrecognised
 * one must render as itself rather than break the page it appears on. */
const UNKNOWN: Entity = { label: "Record", icon: "hash", hue: 0 };

export function entityOf(kind: EntityKind): Entity {
  return ENTITIES[kind] ?? UNKNOWN;
}

/** The CSS colour for a type. Lightness and chroma come from the theme, so this
 * is the only place a hue becomes a colour. */
export const entityColor = (hue: number): string =>
  `oklch(var(--mg-type-l) var(--mg-type-c) ${hue})`;

/** Where an output reference leads: its transaction, at that output's card. The
 * query lets the page find the deposit when no transaction made the output. */
export const outputHref = (txId: string, index: number): string =>
  `/transaction/${txId}?output=${index}#output-${index}`;

/** The output reference in the ledger's encoding of one, or null when the
 * encoding is not known. A deposit's event id is one too: its L2 output takes
 * the Cardano output reference that names the deposit. */
export function outputRefOf(encoded: string): { txId: string; index: number } | null {
  const match = /^(?:d8799f|82)5820([0-9a-f]{64})([0-9a-f]{2,})$/.exec(encoded);
  if (match === null) return null;
  const [, txId, rest] = match as unknown as [string, string, string];
  // The index is one byte below 24, else 18 and one byte, or 19 and two.
  const digits = rest.startsWith("18")
    ? rest.slice(2, 4)
    : rest.startsWith("19")
      ? rest.slice(2, 6)
      : rest.slice(0, 2);
  return { txId, index: parseInt(digits, 16) };
}

/** The deposit that made an output. A deposit is named by a Cardano output
 * reference and its L2 output takes the same one; `id` is its encoding. */
export const depositHref = (txId: string, index: number): string => {
  const hex = (value: number, bytes: number) => value.toString(16).padStart(bytes * 2, "0");
  const tail =
    index < 24 ? hex(index, 1) : index < 256 ? `18${hex(index, 1)}` : `19${hex(index, 2)}`;
  return `/deposits?id=d8799f5820${txId}${tail}ff`;
};
