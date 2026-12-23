import type { Metadata } from "next";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import {
  AssetFingerprint,
  AssetName,
  AssetQuantity,
  CoverageNote,
} from "../../../components/ui/domain/asset";
import { ApiExample } from "../../../components/ui/domain/apiexample";
import { Breadcrumbs } from "../../../components/ui/base/breadcrumbs";
import { Identifier } from "../../../components/ui/domain/identifier";
import { IdentityBar } from "../../../components/ui/domain/identitybar";
import { PageError } from "../../../components/ui/base/pageerror";
import { Callout, Card, EmptyState } from "../../../components/ui/base/layout";
import { RawData } from "../../../components/ui/base/rawdata";
import { DataTable } from "../../../components/ui/base/table";
import { Tabs } from "../../../components/ui/base/tabs";
import { api } from "../../../lib/api";
import { assetLabel, parseAssetUnit } from "../../../lib/asset";
import { listErrorMessage, orNotFound } from "../../../lib/serverErrors";
import { AddressLink } from "../../../components/ui/domain/address";
import { viewerInit } from "../../../lib/viewerInit";
import { groupThousands } from "../../../lib/format";
import { requireOperatorSource } from "../../../lib/source";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ unit: string }>;
}): Promise<Metadata> {
  const { unit } = await params;
  const parsed = parseAssetUnit(unit);
  const label = parsed ? assetLabel(parsed.nameHex).label : unit;
  return {
    title: `Asset ${label}`,
    description: `Native asset ${unit} on Midgard.`,
  };
}

export default async function AssetPage({ params }: { params: Promise<{ unit: string }> }) {
  await requireOperatorSource();
  const { unit } = await params;
  const parsed = parseAssetUnit(unit);
  if (parsed === null) notFound();
  const { policyId, nameHex } = parsed;

  const crumbs = [
    { label: "Overview", href: "/" },
    { label: "Assets", href: "/assets" },
    { label: "Asset" },
  ];

  let data;
  try {
    data = await orNotFound(api.asset(policyId, nameHex, await viewerInit()));
  } catch (e) {
    return (
      <>
        <Breadcrumbs items={crumbs} />
        <IdentityBar title="Asset" overline="Asset unit" value={unit} />
        <PageError message={listErrorMessage(e)} />
      </>
    );
  }

  const { label } = assetLabel(nameHex);

  return (
    <>
      <Breadcrumbs items={crumbs} />
      {/* Identity leads, because the first question about an asset is which
          asset this actually is. A display name does not answer it: two assets
          can share one, and the fingerprint is the only unique short form. */}
      <IdentityBar
        title={label}
        overline="Asset unit (policy + name)"
        value={unit}
        summary={[
          {
            label: "On the ledger",
            value: <AssetQuantity quantity={data.ledgerQuantity} />,
            emphasis: true,
            ...(data.coverage.truncated ? { sub: "Lower bound" } : { sub: "Current ledger" }),
          },
          { label: "Holders", value: data.holderCount },
          { label: "UTxOs scanned", value: groupThousands(String(data.coverage.scanned)) },
        ]}
      >
        <dl className="mt-4 grid gap-x-8 gap-y-3 border-t border-border pt-4 sm:grid-cols-2">
          <Field label="Fingerprint (CIP-14)">
            <AssetFingerprint policyId={policyId} nameHex={nameHex} />
          </Field>
          <Field label="Policy">
            <Identifier value={policyId} head={12} tail={8} />
          </Field>
          <Field label="Name">
            <AssetName nameHex={nameHex} />
            {assetLabel(nameHex).canonical ? null : (
              <span className="mt-0.5 block mg-micro text-text-3">
                Decoded from its bytes. Names are not unique, so compare the fingerprint.
              </span>
            )}
          </Field>
          <Field label="Name bytes (hex)">
            <span className="font-mono mg-caption break-all">
              {nameHex === "" ? "(empty)" : nameHex}
            </span>
          </Field>
        </dl>
      </IdentityBar>

      {/* A complete scan is already stated by the figures above. */}
      {!data.coverage.truncated && data.coverage.undecoded === 0 ? null : (
        <div className="mb-4">
          <CoverageNote coverage={data.coverage} subject="This asset's total" />
        </div>
      )}

      <Tabs
        tabs={[
          {
            id: "holders",
            label: "Holders",
            count: data.holderCount,
            content: (
              <Card>
                {data.holders.length === 0 ? (
                  <EmptyState
                    title="No current holder"
                    hint="No spendable UTxO in the ledger carries this asset. It may have been fully spent, or it may never have existed."
                  />
                ) : (
                  <>
                    <DataTable
                      caption="Addresses holding this asset, largest first"
                      columns={[
                        {
                          header: "Address",
                          cell: (r) => <AddressLink address={r.address} />,
                        },
                        {
                          header: "UTxOs",
                          cell: (r) => <span className="tabular-nums">{r.utxoCount}</span>,
                          align: "right",
                          hideBelow: "sm",
                        },
                        {
                          header: "Quantity",
                          cell: (r) => <AssetQuantity quantity={r.quantity} />,
                          align: "right",
                        },
                      ]}
                      mobileRow={(r) => ({
                        primary: <AddressLink address={r.address} head={10} tail={6} />,
                        secondary: <AssetQuantity quantity={r.quantity} />,
                        details: [{ label: "UTxOs", value: String(r.utxoCount) }],
                      })}
                      rows={[...data.holders]}
                      keyOf={(r) => r.address}
                      emptyTitle="No current holder"
                    />
                    {data.holdersTruncated ? (
                      <div className="border-t border-border p-4">
                        <Callout tone="neutral" title="Showing the 100 largest holders." />
                      </div>
                    ) : null}
                  </>
                )}
              </Card>
            ),
          },
          {
            id: "raw",
            label: "Raw",
            content: (
              <>
                <div className="mb-4">
                  <ApiExample path={`/api/asset?policy_id=${policyId}&asset_name=${nameHex}`} />
                </div>
                <RawData data={data} filename={`asset-${unit}.json`} />
              </>
            ),
          },
        ]}
      />
    </>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="mg-overline">{label}</dt>
      <dd className="mt-0.5 text-sm text-text">{children}</dd>
    </div>
  );
}
