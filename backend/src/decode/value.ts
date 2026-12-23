import type { TransactionView, ValueView } from "./types";

export function sumValues(values: ValueView[]): ValueView {
  let lovelace = 0n;
  const assets: ValueView["assets"] = {};
  for (const value of values) {
    lovelace += value.lovelace;
    for (const [policyId, names] of Object.entries(value.assets)) {
      const policy = assets[policyId] ?? {};
      for (const [assetName, quantity] of Object.entries(names)) {
        policy[assetName] = (policy[assetName] ?? 0n) + quantity;
      }
      assets[policyId] = policy;
    }
  }
  return { lovelace, assets };
}

/** What a transaction paid to an address and took from it. Every input has to
 * be resolved for the second: an unresolved one is unknown, not zero. */
export function addressMovement(tx: TransactionView | null, address: string) {
  const spentComplete = tx?.inputs.every((input) => input.resolved !== null) ?? false;
  return {
    received: tx && sumValues(tx.outputs.filter((o) => o.address === address).map((o) => o.value)),
    spent:
      tx && spentComplete
        ? sumValues(tx.inputs.filter((i) => i.resolved?.address === address).map((i) => i.resolved!.value))
        : null,
    spentComplete,
  };
}
