"use client";

import { isHash32 } from "@midgard-explorer/contracts";
import { useParams } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { RetryButton } from "../../components/ui/base/layout";
import { Identifier } from "../../components/ui/domain/identifier";

const CHECK_MS = 5_000;
/** Two minutes: a transaction that was accepted shows up well within them. */
const CHECKS = 24;

/** Where a transaction page would be, for a hash the node does not know yet.
 * It looks again for a while and opens the page once there is one. A path that
 * names no transaction gets `invalid` instead. */
export function UnknownTransaction({ invalid }: { invalid: ReactNode }) {
  const { txHash } = useParams<{ txHash: string }>();
  return isHash32(txHash) ? <Waiting hash={txHash.toLowerCase()} /> : invalid;
}

function Waiting({ hash }: { hash: string }) {
  const [checks, setChecks] = useState(0);
  const checking = checks < CHECKS;

  useEffect(() => {
    if (!checking) return;
    const timer = setTimeout(async () => {
      const found = await fetch(`/api/transaction?tx_hash=${hash}`).then(
        (res) => res.ok,
        () => false,
      );
      // A reload, because a refresh keeps showing the not-found boundary.
      if (found) window.location.reload();
      else setChecks(checks + 1);
    }, CHECK_MS);
    return () => clearTimeout(timer);
  }, [checking, checks, hash]);

  return (
    <div className="mx-auto max-w-xl py-14 text-center">
      <h1 className="font-display text-2xl font-semibold tracking-tight text-page-title sm:text-title">
        Transaction not found yet
      </h1>
      <p className="mt-2">
        <Identifier value={hash} />
      </p>
      <p className="mt-2 text-body text-page-copy">
        The network does not know this transaction. If it was just sent, it may take a moment to
        appear. If it was sent a while ago, check the hash and the network.
      </p>
      <p role="status" className="mt-5 text-sm text-page-copy">
        {checking ? "Checking again every few seconds…" : "Stopped checking."}
      </p>
      <div className="mt-3">
        <RetryButton onRetry={() => window.location.reload()} label="Check now" />
      </div>
    </div>
  );
}
