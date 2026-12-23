import type { RequestHandler } from "express";
import { HISTORY_LIMIT, pageUtxoRows, UTXO_PAGE_LIMIT } from "../db/address";
import { computeBalance, decodeTransactionSafe, decodeUtxos } from "../decode/transaction";
import { addressMovement } from "../decode/value";
import { toBytes } from "../utils";
import { parsePageQuery } from "../server/validate";
import { depositRow, withdrawalRow } from "./bridge";
import { publicContext } from "./context";
import { MAX_WALK_ROWS, UpstreamError, walk } from "./nodeClient";
import { placeOf } from "./routes";

/** Bridge records shown beside an address's history, newest first. */
const EVENTS_SHOWN = 25;

export const getPublicAddress: RequestHandler = async (req, res) => {
  const { address, utxo_cursor: cursor = "" } = req.query;
  if (typeof address !== "string" || address.length === 0) return res.status(400).json({ error: "Missing address query param." });
  const page = parsePageQuery(req.query.page, HISTORY_LIMIT);
  if (!page.ok) return res.status(400).json({ error: page.error });
  const end = page.value * HISTORY_LIMIT;
  if (end > MAX_WALK_ROWS) return res.status(400).json({ error: "This history does not page that far back." });
  if (typeof cursor !== "string" || !/^(?:[0-9a-fA-F]{2})*$/.test(cursor)) {
    return res.status(400).json({ error: "utxo_cursor must be an even-length hex string." });
  }

  const { node, transactions } = publicContext();
  const chain = await publicContext().chain.current();
  let reads;
  try {
    reads = await Promise.all([
      walk("utxos", (at) => node.utxos(address, at.cursor), MAX_WALK_ROWS),
      walk("txs", (at) => node.txs({ ...at, address }), end + 1),
      node.deposits({ limit: EVENTS_SHOWN, address }),
      node.withdrawals({ limit: EVENTS_SHOWN, address }),
    ]);
  } catch (error) {
    if (error instanceof UpstreamError && error.status === 400) return res.status(400).json({ error: "This is not a Midgard address." });
    throw error;
  }
  const [utxos, txs, { deposits }, { withdrawals }] = reads;

  transactions.keep(txs.rows);
  const outputs = pageUtxoRows(
    utxos.rows.map(({ outref, outputCbor }) => ({ outref: toBytes(outref), output: toBytes(outputCbor) })),
    cursor || undefined,
  );
  const [{ balance, undecodedOutputs }, utxoViews, history, withdrawalRows] = await Promise.all([
    computeBalance(utxos.rows.map(({ outputCbor }) => toBytes(outputCbor))),
    decodeUtxos(outputs.page),
    Promise.all(
      txs.rows.slice(end - HISTORY_LIMIT, end).map(async ({ txId, tx, headerHash }) => {
        const decoded = await decodeTransactionSafe(toBytes(tx), transactions.creators);
        return {
          tx_id: txId,
          address,
          ...placeOf(chain, chain.position(headerHash) ?? null),
          ...addressMovement(decoded.transaction, address),
          transaction: decoded.transaction,
          decodeError: decoded.error,
        };
      }),
    ),
    Promise.all(withdrawals.map(withdrawalRow)),
  ]);
  return res.json({
    balance,
    undecodedOutputs,
    utxoCount: outputs.total,
    utxos: utxoViews,
    utxoLimit: UTXO_PAGE_LIMIT,
    utxoCursor: outputs.nextCursor,
    hasMoreUtxos: outputs.nextCursor !== null,
    utxosTruncated: !utxos.ended,
    txCount: txs.ended ? txs.rows.length : null,
    historyPage: page.value,
    hasNextPage: txs.rows.length > end && end < MAX_WALK_ROWS,
    limit: HISTORY_LIMIT,
    firstActivity: txs.ended ? (txs.rows.at(-1)?.blockTime ?? null) : null,
    latestActivity: txs.rows.find((tx) => tx.blockTime !== null)?.blockTime ?? null,
    history,
    deposits: deposits.map(depositRow),
    withdrawals: withdrawalRows,
  });
};
