import type { Metadata } from "next";
import { isHash28 } from "@midgard-explorer/contracts";
import { notFound } from "next/navigation";
import { Breadcrumbs } from "../../../components/ui/base/breadcrumbs";
import { IdentityBar } from "../../../components/ui/domain/identitybar";
import { PageError } from "../../../components/ui/base/pageerror";
import { BlockView } from "../../../features/block/BlockView";
import { api } from "../../../lib/api";
import { expectedFinal } from "../../../lib/expectedFinal";
import { parsePage } from "../../../lib/parsePage";
import { listErrorMessage, orNotFound } from "../../../lib/serverErrors";
import { truncateId } from "../../../lib/format";
import { viewerInit } from "../../../lib/viewerInit";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ headerHash: string }>;
}): Promise<Metadata> {
  const { headerHash } = await params;
  return {
    title: `Block ${truncateId(headerHash)}`,
    description: `Midgard block ${headerHash}.`,
  };
}

export default async function BlockPage({
  params,
  searchParams,
}: {
  params: Promise<{ headerHash: string }>;
  searchParams: Promise<{ page?: string }>;
}) {
  const { headerHash } = await params;
  if (!isHash28(headerHash)) notFound();
  const hash = headerHash.toLowerCase();
  const page = parsePage((await searchParams).page);

  let data;
  const init = await viewerInit();
  try {
    data = await orNotFound(api.block(hash, init, page));
  } catch (e) {
    return (
      <>
        <Breadcrumbs
          items={[
            { label: "Overview", href: "/" },
            { label: "Blocks", href: "/blocks" },
            { label: "Block" },
          ]}
        />
        <IdentityBar title="Block" overline="Block header hash" value={hash} />
        <PageError message={listErrorMessage(e)} />
      </>
    );
  }

  // Cardano-observed evidence is independent from the node DB. Its absence
  // must not make an otherwise valid node block fail to render.

  return (
    <BlockView
      hash={hash}
      data={data}
      expectedFinal={await expectedFinal(data.finalization, init)}
    />
  );
}
