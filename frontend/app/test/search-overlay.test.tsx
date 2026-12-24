// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SearchBox } from "../src/components/search/SearchOverlay";
import { NodeSourceProvider } from "../src/components/shell/SourceContext";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }), usePathname: () => "/" }));

const HASH = "ab".repeat(32);

beforeEach(() => {
  push.mockReset();
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Types the hash and presses Enter at once, before any answer. */
const enter = (answer: () => Response) => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => answer()),
  );
  render(
    <NodeSourceProvider value={true}>
      <SearchBox variant="hero" />
    </NodeSourceProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: /^Search/ }));
  const input = screen.getByRole("textbox");
  fireEvent.change(input, { target: { value: HASH } });
  fireEvent.submit(input.closest("form")!);
  expect(push).not.toHaveBeenCalled();
};

it("opens what the lookup finds, though Enter came before the answer", async () => {
  enter(() => Response.json({ hits: [{ kind: "deposit", eventId: "d8", txHash: HASH }] }));
  await waitFor(() => expect(push).toHaveBeenCalledWith("/deposits?id=d8"));
});

it("opens the transaction page when the lookup finds nothing", async () => {
  enter(() => Response.json({ hits: [] }));
  await waitFor(() => expect(push).toHaveBeenCalledWith(`/transaction/${HASH}`));
});

it("does not call a failed lookup an unknown record", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ upstream: "unavailable" }, { status: 503 })),
  );
  render(
    <NodeSourceProvider value={true}>
      <SearchBox variant="hero" />
    </NodeSourceProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: /^Search/ }));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: HASH } });
  expect(await screen.findByText(/lookup failed/)).toBeTruthy();
  expect(screen.queryByText(/No record on this network/)).toBeNull();
});
