# 10. A public source: a Midgard node's HTTP API

Accepted 2026-10-20, rewritten 2026-12-22. Amends ADR 0007 by adding a source;
replaces nothing.

## Decision

The backend has a second L2 source, selected with `L2_SOURCE=public`. It opens
no database. Everything it serves comes from the HTTP API of one public read
node, `mg-node` run with `--archive`, so the explorer needs nothing an operator
keeps private. `replica`, the default, is unchanged.

The first version of this source kept its own archive of data availability
payloads, fetched over libp2p and verified by a separate command. The node now
serves the same blocks, already verified, together with what the payloads never
held: addresses, bridge events, forced transactions and settlement levels. The
archive and its ingester are deleted.

## How it reads

`backend/src/public/` holds the whole source.

- **The chain is walked once.** `chain.ts` reads every block's summary when the
  process starts and keeps it, about 300 bytes a block. A walk that fails goes on
  from where it stopped. After that it reads from the tip to the first block it
  already holds, at most once every four seconds for all viewers. Totals,
  numbered pages and hourly charts come from that list.
- **What a block fixed is read once.** Transaction bodies, their order in a
  block and deposit outputs are kept within a budget (`transactions.ts`).
  Viewers asking for the same thing at the same time share one read.
- **The node's limit is respected.** All viewers share the backend's address,
  and the node allows 30 reads a second for one address. `nodeClient.ts` spaces
  its reads under that and passes the node's `Retry-After` on to the caller.
- **An outage does not empty the pages.** What was read keeps serving, marked
  stale, and a request waits at most a second for something newer. Until the
  node has answered once, requests answer 503 rather than an empty chain.
  `/readyz` fails when the node does not answer, or answers for another
  deployment than the manifest names; the hub oracle policy tells them apart.

Transaction bodies are decoded here, with Midgard's own codec. The codec does
not depend on the deployment profile (`backend/vendor/PROVENANCE.md`).

## What the decision costs

- **No block numbers.** A node that joined from a snapshot cannot know them, so
  blocks are named by hash.
- **Totals count what the node lists.** On a node that joined from a snapshot
  they begin at the snapshot, not at the first block.
- **Settlement is the node's word.** Each block carries the node's level:
  landed, safe, merged or final. No times are known for those steps.
- **A removed block is not remembered.** It leaves the lists within seconds and
  its page answers 404, because the node no longer knows it.
- **No page for what the node does not serve.** The state queue, asset pages,
  the list of Cardano transactions, and blocks by number are not in this
  source's catalogue, its API document or its navigation
  (`backend/src/public/catalogue.ts`).
- **Waiting times start when the explorer first saw the work.** The node gives no
  acceptance time, so a restart of the explorer makes them too short, never too
  long.
- **A deposit or withdrawal deep in a list is shown without its amount.** The
  node looks one up by id without it, and the list is searched 2,000 deep.
- **Its own start command.** `pnpm dev` and `pnpm readiness` check the node
  database, so public mode starts with `pnpm dev:server` or `pnpm start`.
