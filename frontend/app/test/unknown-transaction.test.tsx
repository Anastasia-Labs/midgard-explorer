// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { UnknownTransaction } from "../src/features/transaction/UnknownTransaction";

const params = { txHash: "" };
vi.mock("next/navigation", () => ({ useParams: () => params }));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("looks for a transaction that may be on its way, and stops after a while", async () => {
  vi.useFakeTimers();
  const fetched = vi.fn(async () => new Response(null, { status: 404 }));
  vi.stubGlobal("fetch", fetched);
  params.txHash = "AB".repeat(32);
  render(<UnknownTransaction invalid="no such page" />);
  expect(screen.getByRole("heading", { name: "Transaction not found yet" })).toBeTruthy();
  // Each check is armed by the render after the one before it.
  const wait = async (seconds: number) => {
    for (let s = 0; s < seconds; s += 1) await act(() => vi.advanceTimersByTimeAsync(1_000));
  };
  await wait(11);
  expect(fetched).toHaveBeenCalledTimes(2);
  expect(fetched).toHaveBeenCalledWith(`/api/transaction?tx_hash=${"ab".repeat(32)}`);
  await wait(180);
  expect(screen.getByRole("status").textContent).toBe("Stopped checking.");
  expect(fetched.mock.calls.length).toBeLessThan(30);
  expect(screen.getByRole("button", { name: "Check now" })).toBeTruthy();
});

it("leaves a path that names no transaction to the ordinary page", () => {
  params.txHash = "not-a-hash";
  render(<UnknownTransaction invalid="no such page" />);
  expect(screen.getByText("no such page")).toBeTruthy();
});
