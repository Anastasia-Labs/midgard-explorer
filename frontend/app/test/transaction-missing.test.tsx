import { beforeEach, expect, it, vi } from "vitest";
import TransactionPage from "../src/app/transaction/[txHash]/page";
import { api, ApiError } from "../src/lib/api";
import { depositId } from "../src/lib/entities";

vi.mock("../src/lib/viewerInit", () => ({ viewerInit: async () => ({}) }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  redirect: (href: string) => {
    throw new Error(`REDIRECT ${href}`);
  },
}));

const hash = "12".repeat(32);
const page = () =>
  TransactionPage({
    params: Promise.resolve({ txHash: hash }),
    searchParams: Promise.resolve({ output: "0" }),
  });
const deposits = (count: number) =>
  vi
    .spyOn(api, "depositsPage")
    .mockResolvedValue({ rows: Array(count).fill({}) } as unknown as Awaited<
      ReturnType<typeof api.depositsPage>
    >);

beforeEach(() => {
  vi.spyOn(api, "transaction").mockRejectedValue(
    new ApiError("/api/transaction", "http_404", 404, false, "Not found."),
  );
});

it("sends an output a deposit made to that deposit", async () => {
  const looked = deposits(1);
  await expect(page()).rejects.toThrow(`REDIRECT /deposits?id=${depositId(hash, 0)}`);
  expect(looked).toHaveBeenCalledWith(1, {}, depositId(hash, 0));
});

it("says not found for an output that neither made", async () => {
  deposits(0);
  await expect(page()).rejects.toThrow("NOT_FOUND");
});
