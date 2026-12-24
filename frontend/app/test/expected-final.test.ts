import type { BlockFinalization } from "@midgard-explorer/contracts";
import { beforeEach, expect, it, vi } from "vitest";
import { api } from "../src/lib/api";
import { expectedFinal } from "../src/lib/expectedFinal";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

const block = (status: string) =>
  ({ status, blockEndTime: "2026-12-23T00:00:00.000Z" }) as unknown as BlockFinalization;

const source = (sourceKind: string) =>
  vi
    .spyOn(api, "source")
    .mockResolvedValue({ sourceKind } as unknown as Awaited<ReturnType<typeof api.source>>);

beforeEach(() => {
  source("node");
  vi.spyOn(api, "network").mockResolvedValue({
    protocol: { blockMaturityMs: 7 * 86_400_000 },
  } as unknown as Awaited<ReturnType<typeof api.network>>);
});

it("adds the challenge period to the time of a block still open to challenge", async () => {
  expect(await expectedFinal(block("waiting_to_merge"), {})).toBe("2026-12-30T00:00:00.000Z");
});

it("gives no date once merged, for a transaction in no block, or without a published period", async () => {
  expect(await expectedFinal(block("merged"), {})).toBeNull();
  expect(await expectedFinal(null, {})).toBeNull();
  source("primary");
  expect(await expectedFinal(block("waiting_to_merge"), {})).toBeNull();
});

it("still knows a node's explorer when the backend does not answer", async () => {
  await expectedFinal(block("waiting_to_merge"), {});
  vi.spyOn(api, "source").mockRejectedValue(new Error("down"));
  expect(await expectedFinal(block("waiting_to_merge"), {})).not.toBeNull();
});
