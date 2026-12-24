import { afterEach, describe, expect, it, vi } from "vitest";
import { NodeClient } from "../src/public/nodeClient.js";

afterEach(() => vi.restoreAllMocks());

describe("public node reads", () => {
  it("removes a timed-out waiter so the next request gets the released slot", async () => {
    const controllers: AbortController[] = [];
    vi.spyOn(AbortSignal, "timeout").mockImplementation(() => {
      const controller = new AbortController();
      controllers.push(controller);
      return controller.signal;
    });
    let finish!: (response: Response) => void;
    const fetcher = vi.fn<typeof fetch>()
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
      .mockResolvedValue(new Response(JSON.stringify({ network: "next" })));
    const client = new NodeClient("http://node.invalid", { maxInFlight: 1, fetch: fetcher });
    const first = client.protocolInfo();
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    const expired = client.protocolInfo();
    const refused = expect(expired).rejects.toMatchObject({ reason: "unavailable" });
    controllers[1]!.abort();
    await refused;
    const next = client.protocolInfo();
    finish(new Response(JSON.stringify({ network: "first" })));
    await expect(first).resolves.toEqual({ network: "first" });
    await expect(next).resolves.toEqual({ network: "next" });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("cancels an error body before returning the node's retry response", async () => {
    const cancel = vi.fn();
    const response = new Response(new ReadableStream({ cancel }), {
      status: 429, headers: { "retry-after": "7" },
    });
    const client = new NodeClient("http://node.invalid", {
      fetch: vi.fn<typeof fetch>().mockResolvedValue(response),
    });
    await expect(client.protocolInfo()).rejects.toMatchObject({ reason: "rate_limited", retryAfterSeconds: 7 });
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("stays under the node's 30 reads a second however many viewers ask", async () => {
    vi.useFakeTimers();
    const sent: number[] = [];
    const client = new NodeClient("http://node.invalid", {
      timeoutMs: 60_000,
      fetch: async () => {
        sent.push(Date.now());
        return new Response("{}");
      },
    });
    const reads = Promise.all(Array.from({ length: 100 }, () => client.protocolInfo()));
    await vi.runAllTimersAsync();
    await reads;
    expect(sent).toHaveLength(100);
    for (const start of sent) {
      expect(sent.filter((at) => at >= start && at < start + 1_000).length).toBeLessThanOrEqual(30);
    }
    expect(sent.at(-1)! - sent[0]!).toBeLessThanOrEqual(5_000);
    vi.useRealTimers();
  });
});
