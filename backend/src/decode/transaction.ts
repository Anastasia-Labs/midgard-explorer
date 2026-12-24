import { getCodec, type MidgardCodec } from "./codec";
import type {
  AddressKind,
  AddressIdentityView,
  AssetMap,
  DatumView,
  InputView,
  MintedAsset,
  OutRef,
  OutputView,
  RedeemerView,
  ScriptLanguage,
  ScriptRefView,
  ScriptWitnessView,
  TransactionView,
  ValueView,
} from "./types";

/**
 * Injected lookup that turns a spend-input outref into its produced output bytes
 * (kept out of this module so the adapter stays free of DB concerns). Returns null
 * when the UTxO can't be resolved.
 */
export type OutRefLookup = (
  outref: Uint8Array,
) => Promise<{ address: string; output: Uint8Array } | null>;

const SUPPORTED_VERSION = 1n;

/**
 * Options for the shape of a decoded transaction.
 *
 * `includeCbor` is off by default so list routes never inline a transaction's
 * own bytes into every row. The single-transaction route turns it on.
 */
export type DecodeOptions = {
  includeCbor?: boolean;
  /**
   * Resolves many outrefs at once, so the decoder can answer every input from
   * one round trip instead of one per input.
   *
   * Optional, and the decoder works without it: a caller that supplies nothing
   * gets the previous behaviour. Supplying it changes cost, never meaning, and
   * anything the batch missed still falls back to the single lookup.
   */
  bulkLookup?: (outrefs: Uint8Array[]) => Promise<Map<string, { address: string; output: Uint8Array }>>;
  /**
   * The bodies of the transactions that created this transaction's inputs, by
   * transaction id (hex). Consulted only for an input the ledger lookups did
   * not resolve: once an output is spent it leaves the ledger, but the
   * transaction that made it still lists it. Never used for this
   * transaction's own outputs, whose ledger presence is what their state says.
   */
  creatingTransactions?: (txIds: string[]) => Promise<Map<string, Uint8Array>>;
  /**
   * The output a deposit created under this reference, or null. A deposit has
   * no transaction body, so this is asked only for references whose
   * transaction `creatingTransactions` did not answer.
   */
  depositOutput?: (ref: { txId: string; index: number }) => Promise<{ address: string; output: Uint8Array } | null>;
};

/**
 * Cap on the transaction CBOR returned inline.
 *
 * Midgard constrains individual transaction fields to 14 KB, so a whole
 * transaction can still run well past that. Past this cap the hex is cut and
 * `cborTruncated` says so, because a silently shortened hex string is worse
 * than no hex at all: it looks decodable and is not.
 */
export const MAX_INLINE_CBOR_BYTES = 64 * 1024;

/** A transaction can carry many inputs and outputs. Each live-state resolution
 * is one database query, so firing all of them simultaneously lets one valid
 * transaction monopolize the connection pool. */
export const MAX_LEDGER_LOOKUP_CONCURRENCY = 8;

async function mapBounded<A, B>(
  values: readonly A[],
  project: (value: A, index: number) => Promise<B>,
): Promise<B[]> {
  const result = new Array<B>(values.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < values.length) {
      const index = cursor;
      cursor += 1;
      result[index] = await project(values[index]!, index);
    }
  };
  await Promise.all(
    Array.from(
      { length: Math.min(values.length, MAX_LEDGER_LOOKUP_CONCURRENCY) },
      worker,
    ),
  );
  return result;
}

/** CBOR that will not render to JSON degrades to hex rather than throwing: a
 * datum shape the codec cannot read must not take a whole page down. */
const tryJson = (
  decode: (bytes: Uint8Array) => unknown,
  bytes: Uint8Array,
): unknown | null => {
  try {
    return jsonSafe(decode(bytes));
  } catch {
    return null;
  }
};

/** Decoded CBOR carries bigints and byte strings, neither of which survive
 * JSON. Bytes become hex and bigints become decimal strings, matching how every
 * other numeric field crosses this boundary. */
const jsonSafe = (value: unknown): unknown => {
  if (value instanceof Uint8Array) return toHex(value);
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map(jsonSafe);
  if (value instanceof Map) {
    return Object.fromEntries(
      [...value].map(([k, v]) => [String(jsonSafe(k)), jsonSafe(v)]),
    );
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, jsonSafe(v)]),
    );
  }
  return value;
};

/** A Midgard redeemer witness item: `84 <purpose> <index> <redeemer as bytes>
 * 82 <mem> <steps>`. The redeemer data is a byte string holding its own CBOR.
 * An item that does not decode keeps its bytes and leaves the structured fields
 * null rather than guessing at a layout. */
const readRedeemer = (
  item: Uint8Array,
  codec: MidgardCodec,
): RedeemerView => {
  const view: RedeemerView = {
    cborHex: toHex(item),
    tag: null,
    purpose: null,
    index: null,
    data: null,
    exUnits: null,
  };
  let witness: ReturnType<MidgardCodec["decodeMidgardRedeemerWitnessItem"]>;
  try {
    witness = codec.decodeMidgardRedeemerWitnessItem(item);
  } catch {
    return view;
  }
  const tag: number = codec.MIDGARD_REDEEMER_PURPOSE_TAGS[witness.purpose];
  let data: unknown = toHex(witness.redeemerCbor);
  try {
    data = jsonSafe(codec.decodeSingleCbor(witness.redeemerCbor));
  } catch {
    // Data that is not one CBOR item stays as its hex.
  }
  return {
    ...view,
    tag,
    purpose: redeemerPurpose(tag),
    index: Number(witness.index),
    data,
    exUnits: {
      mem: BigInt(witness.executionUnits.memory),
      steps: BigInt(witness.executionUnits.steps),
    },
  };
};

export const redeemerPurpose = (tag: number): string => {
  const purposes: Record<number, string> = {
    0: "spend",
    1: "mint",
    2: "certificate",
    3: "reward",
    4: "vote",
    5: "propose",
    // Midgard extends the Cardano redeemer tags with a receiving-script
    // purpose for protected outputs. It is evaluated by phase B and must not
    // surface as an opaque "tag 6" in the explorer.
    6: "receive",
  };
  return purposes[tag] ?? `tag ${tag}`;
};

const toHex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");

/** Flatten the codec's nested ReadonlyMap value into a JSON-serializable object. */
const assetsToRecord = (
  assets: ReadonlyMap<string, ReadonlyMap<string, bigint>>,
): AssetMap => {
  const out: AssetMap = {};
  for (const [policyId, names] of assets) {
    const inner: Record<string, bigint> = {};
    for (const [assetName, quantity] of names) inner[assetName] = quantity;
    out[policyId] = inner;
  }
  return out;
};

const toValueView = (value: {
  lovelace: bigint;
  assets: ReadonlyMap<string, ReadonlyMap<string, bigint>>;
}): ValueView => ({
  lovelace: value.lovelace,
  assets: assetsToRecord(value.assets),
});

/**
 * Decode a Midgard-native canonical-CBOR transaction (the `tx` column of the
 * immutable/mempool tables) into the frontend JSON contract.
 *
 * Throws on an unsupported format version so a future codec change surfaces as a
 * clear error rather than silently mis-decoded data.
 */
export async function decodeTransaction(
  txBytes: Uint8Array,
  lookup?: OutRefLookup,
  options?: DecodeOptions,
): Promise<TransactionView> {
  const codec = await getCodec();

  const full = codec.decodeMidgardNativeTxFullFromCanonicalCbor(
    Buffer.from(txBytes),
  );
  if (full.version !== SUPPORTED_VERSION) {
    throw new Error(
      `Unsupported Midgard tx format version: ${full.version} (expected ${SUPPORTED_VERSION})`,
    );
  }

  const identityFromText = (address: string): AddressIdentityView => {
    const decoded = codec.decodeMidgardAddressText(address);
    return {
      payment: {
        kind: decoded.paymentCredential.kind as AddressKind,
        hash: toHex(decoded.paymentCredential.hash),
      },
      stake: decoded.stakeCredential
        ? {
            kind: decoded.stakeCredential.kind as AddressKind,
            hash: toHex(decoded.stakeCredential.hash),
          }
        : null,
      protected: decoded.protected,
      networkId: decoded.networkId,
    };
  };

  // Each spend/reference input preimage item is the fixed 38-byte out-ref,
  // whose two-byte index a generic strict CBOR decoder rejects as non-minimal.
  const decodeOutRef = (bytes: Uint8Array): OutRef => {
    const { txId, outputIndex } = codec.decodeMidgardSpendInputItem(bytes);
    return { txId: toHex(txId), index: outputIndex };
  };

  const resolveInputWith = async (
    resolver: OutRefLookup | undefined,
    item: Uint8Array,
  ): Promise<InputView> => {
    const ref = decodeOutRef(item);
    if (!resolver) return { ...ref, resolved: null };
    // The raw preimage item is the canonical outref key used by the ledger.
    const hit = await resolver(item);
    if (!hit) return { ...ref, resolved: null };
    const output = codec.decodeMidgardTxOutput(Buffer.from(hit.output));
    return {
      ...ref,
      resolved: {
        address: hit.address,
        addressKind: codec.decodeMidgardAddressText(hit.address)
          .paymentCredential.kind as AddressKind,
        identity: identityFromText(hit.address),
        value: toValueView(output.value),
      },
    };
  };

  const spendItems = codec.decodeMidgardNativeByteListPreimage(
    full.body.spendInputsPreimageCbor,
  );
  const referenceItems = codec.decodeMidgardNativeByteListPreimage(
    full.body.referenceInputsPreimageCbor,
  );

  const txIdBytes = codec.computeMidgardNativeTxId(full);
  const outputItems = codec.decodeMidgardNativeByteListPreimage(
    full.body.outputsPreimageCbor,
  );

  // One round trip for everything this transaction will ask about: its inputs,
  // its reference inputs, AND the outref of each of its own outputs, which is
  // consulted to say whether that output has since been spent.
  //
  // The outputs were the larger half and were missed by the first version of
  // this: a transaction with two inputs and twenty outputs still cost twenty
  // one-row queries. The test asserts the total call count for exactly that
  // reason, and it is what caught the omission.
  const outputOutrefs = outputItems.map((_, index) =>
    codec.encodeMidgardSpendInputItem({ txId: Buffer.from(txIdBytes), outputIndex: index }),
  );
  const prefetched =
    options?.bulkLookup && lookup
      ? await options.bulkLookup([...spendItems, ...referenceItems, ...outputOutrefs])
      : null;
  // The batch is AUTHORITATIVE for what it was asked about. A miss means the
  // UTxO is absent, which is the common case for a historical transaction whose
  // inputs have long since been spent, and re-querying each one would make
  // batching slower than not batching at all. Only an outref outside the
  // prefetched set falls through, which cannot happen while the set is built
  // from the same three lists that are resolved below.
  const requested = new Set(
    [...spendItems, ...referenceItems, ...outputOutrefs].map((o) =>
      Buffer.from(o).toString("hex"),
    ),
  );
  const resolve: OutRefLookup | undefined =
    prefetched === null
      ? lookup
      : async (outref) => {
          const key = Buffer.from(outref).toString("hex");
          const hit = prefetched.get(key);
          if (hit) return hit;
          return requested.has(key) ? null : lookup ? await lookup(outref) : null;
        };

  const fromLedger = await mapBounded(spendItems, (item) => resolveInputWith(resolve, item));
  const referenceFromLedger = await mapBounded(referenceItems, (item) =>
    resolveInputWith(resolve, item),
  );

  // Inputs the ledger no longer holds, resolved from the bodies of the
  // transactions that created them, in one call for all of them.
  const unresolved = [...fromLedger, ...referenceFromLedger].filter((i) => i.resolved === null);
  const creatorIds = [...new Set(unresolved.map((i) => i.txId))];
  const creators =
    options?.creatingTransactions && creatorIds.length > 0
      ? await options.creatingTransactions(creatorIds)
      : new Map<string, Uint8Array>();
  const outputsOf = new Map<string, Uint8Array[]>();
  // A creator this codec cannot read (an older codec, a CML-format genesis
  // output) resolves nothing, so the input stays unresolved as it was before
  // this fallback, rather than failing the whole transaction view.
  const fromCreator: OutRefLookup = async (outref) => {
    const { txId, index } = decodeOutRef(outref);
    const body = creators.get(txId);
    if (body === undefined) return (await options?.depositOutput?.({ txId, index })) ?? null;
    if (!outputsOf.has(txId)) {
      try {
        const creator = codec.decodeMidgardNativeTxFullFromCanonicalCbor(Buffer.from(body));
        outputsOf.set(
          txId,
          codec.decodeMidgardNativeByteListPreimage(creator.body.outputsPreimageCbor),
        );
      } catch {
        outputsOf.set(txId, []);
      }
    }
    const item = outputsOf.get(txId)![index];
    if (item === undefined) return null;
    try {
      const output = codec.decodeMidgardTxOutput(item);
      return { address: codec.encodeMidgardAddressText(output.address), output: item };
    } catch {
      return null;
    }
  };
  const completed = (views: InputView[], items: Uint8Array[]) =>
    mapBounded(views, async (view, i) =>
      view.resolved !== null ? view : resolveInputWith(fromCreator, items[i]!),
    );
  const inputs = await completed(fromLedger, spendItems);
  const referenceInputs = await completed(referenceFromLedger, referenceItems);

  const txId = toHex(txIdBytes);
  const outputs: OutputView[] = await mapBounded(
    outputItems,
    async (item, index) => {
      const output = codec.decodeMidgardTxOutput(item);
      const address = codec.encodeMidgardAddressText(output.address);
      const datum: DatumView | null =
        output.datum === undefined
          ? null
          : {
              cborHex: toHex(output.datum.cbor),
              json: tryJson(
                (b) => codec.decodeSingleCbor(b),
                output.datum.cbor,
              ),
            };
      const scriptRef: ScriptRefView | null =
        output.script_ref === undefined
          ? null
          : {
              hash: codec.hashMidgardVersionedScript(output.script_ref),
              language: output.script_ref.language as ScriptLanguage,
              cborHex: toHex(
                codec.encodeMidgardVersionedScript(output.script_ref),
              ),
              source: "reference_output",
              hashVerified: true,
            };
      const outref = outputOutrefs[index]!;
      const current = resolve ? await resolve(outref) : null;
      return {
        index,
        address,
        addressKind: codec.paymentCredentialFromMidgardAddress(output.address)
          .kind as AddressKind,
        identity: identityFromText(address),
        value: toValueView(output.value),
        hasDatum: output.datum !== undefined,
        hasScriptRef: output.script_ref !== undefined,
        datum,
        scriptRef,
        state: {
          status: lookup
            ? current
              ? "unspent"
              : "not_in_current_ledger"
            : "unknown",
          consumedBy: null,
        },
      };
    },
  );

  const decodedMint = codec.decodeMidgardNativeMint(full.body.mintPreimageCbor);
  // A mint's own map is the only place the per-asset quantities live, and a
  // negative one is a burn. `policyIds` alone could not tell a mint of a token
  // from a burn of it.
  const mintedAssets = (): MintedAsset[] => {
    if (!decodedMint) return [];
    const out: MintedAsset[] = [];
    const policies = decodedMint.mint.keys();
    for (let i = 0; i < policies.len(); i += 1) {
      const policy = policies.get(i);
      const assets = decodedMint.mint.get_assets(policy);
      if (!assets) continue;
      const names = assets.keys();
      for (let j = 0; j < names.len(); j += 1) {
        const name = names.get(j);
        const quantity = assets.get(name);
        if (quantity === undefined) continue;
        out.push({
          policyId: policy.to_hex(),
          assetName: name.to_hex(),
          quantity,
        });
      }
    }
    return out;
  };
  const mint = decodedMint
    ? { policyIds: [...decodedMint.policyIds], assets: mintedAssets() }
    : null;

  // Witness preimages are §5.1 field preimages, read with the codec's own field
  // decoder. The counts stay so existing readers keep working; the lists beside
  // them are what a developer debugging a script actually needs.
  const countItems = (preimage: Uint8Array): number =>
    codec.decodeMidgardNativeByteListPreimage(preimage).length;

  const scripts: ScriptWitnessView[] = codec
    .decodeMidgardVersionedScriptListPreimage(
      full.witnessSet.scriptTxWitsPreimageCbor,
    )
    .map((script) => ({
      hash: codec.hashMidgardVersionedScript(script),
      language: script.language as ScriptLanguage,
      cborHex: toHex(codec.encodeMidgardVersionedScript(script)),
      source: "witness_set" as const,
      hashVerified: true as const,
    }));

  const redeemers: RedeemerView[] = codec
    .decodeMidgardNativeByteListPreimage(
      full.witnessSet.redeemerTxWitsPreimageCbor,
    )
    .map((item) => readRedeemer(item, codec));

  const noneTime = codec.MIDGARD_POSIX_TIME_NONE;
  const noneNetwork = codec.MIDGARD_NATIVE_NETWORK_ID_NONE;
  const { body } = full;
  const hashOrNull = (hash: Uint8Array): string | null =>
    Buffer.from(hash).equals(Buffer.from(codec.EMPTY_NULL_ROOT))
      ? null
      : toHex(hash);
  const requiredObservers = codec
    .decodeMidgardNativeByteListPreimage(body.requiredObserversPreimageCbor)
    .map(toHex);
  const requiredSigners = codec
    .decodeMidgardNativeByteListPreimage(body.requiredSignersPreimageCbor)
    .map(toHex);
  const auxiliaryDataHash = hashOrNull(body.auxiliaryDataHash);

  return {
    txId,
    formatVersion: Number(full.version),
    validity: full.validity,
    fee: body.fee,
    validityInterval: {
      start:
        body.validityIntervalStart === noneTime
          ? null
          : body.validityIntervalStart,
      end:
        body.validityIntervalEnd === noneTime ? null : body.validityIntervalEnd,
    },
    networkId: body.networkId === noneNetwork ? null : Number(body.networkId),
    inputs,
    referenceInputs,
    outputs,
    mint,
    requiredObservers,
    requiredSigners,
    scriptIntegrityHash: hashOrNull(body.scriptIntegrityHash),
    auxiliaryDataHash,
    capabilities: {
      collateral: {
        state: "not_supported",
      },
      metadata: {
        state: auxiliaryDataHash === null ? "not_present" : "hash_only",
      },
      certificates: {
        state: "not_supported",
      },
      withdrawals: {
        state: requiredObservers.length === 0 ? "not_present" : "available",
      },
      governance: {
        state: "not_supported",
      },
      protocolEvents: {
        state: "not_emitted",
      },
      executionTrace: {
        state: "commitment_only",
      },
      consumedBy: {
        state: "not_indexed",
      },
    },
    witnesses: {
      vkeyCount: countItems(full.witnessSet.addrTxWitsPreimageCbor),
      scriptCount: countItems(full.witnessSet.scriptTxWitsPreimageCbor),
      redeemerCount: countItems(full.witnessSet.redeemerTxWitsPreimageCbor),
      scripts,
      redeemers,
    },
    cborHex: options?.includeCbor
      ? toHex(txBytes.subarray(0, MAX_INLINE_CBOR_BYTES))
      : null,
    cborTruncated:
      options?.includeCbor === true && txBytes.length > MAX_INLINE_CBOR_BYTES,
    size: txBytes.length,
  };
}

/**
 * Sum a set of ledger outputs (Midgard-native canonical CBOR) into a single value.
 * Used for an address balance computed from the ledger rather than replayed from a
 * partial tx history on the client.
 *
 * Outputs the codec cannot decode (e.g. genesis rows written in CML array form
 * rather than Midgard-native map form) are skipped and counted in
 * `undecodedOutputs`, so one bad row degrades the balance instead of failing it.
 */
export async function computeBalance(
  outputs: Uint8Array[],
): Promise<{ balance: ValueView; undecodedOutputs: number }> {
  const codec = await getCodec();
  let lovelace = 0n;
  let undecodedOutputs = 0;
  const assets = new Map<string, Map<string, bigint>>();
  for (const bytes of outputs) {
    let value;
    try {
      ({ value } = codec.decodeMidgardTxOutput(Buffer.from(bytes)));
    } catch {
      undecodedOutputs += 1;
      continue;
    }
    lovelace += value.lovelace;
    for (const [policyId, names] of value.assets) {
      const inner = assets.get(policyId) ?? new Map<string, bigint>();
      for (const [assetName, quantity] of names) {
        inner.set(assetName, (inner.get(assetName) ?? 0n) + quantity);
      }
      assets.set(policyId, inner);
    }
  }
  return { balance: toValueView({ lovelace, assets }), undecodedOutputs };
}

export type UtxoView = {
  txId: string | null;
  index: number | null;
  /** The canonical ledger key, kept whether or not it parsed into a pair. */
  outRefHex: string;
  value: ValueView | null;
  hasDatum: boolean;
  hasScriptRef: boolean;
  decodeError: string | null;
};

/**
 * The individual UTxOs behind a balance.
 *
 * A UTxO whose output will not decode is still a UTxO, so it is returned with
 * a null value and its error rather than dropped: an address holding six UTxOs
 * of which one is unreadable should show six rows and one warning, not five
 * rows and a silently smaller total. The outref is kept even when it fails to
 * parse into a transaction and index, because it is the ledger's own key and
 * remains the only handle on that entry.
 */
export async function decodeUtxos(
  rows: Array<{ output: Uint8Array; outref: Uint8Array }>,
): Promise<UtxoView[]> {
  const codec = await getCodec();
  return rows.map((row) => {
    const outRefHex = toHex(row.outref);
    let txId: string | null = null;
    let index: number | null = null;
    try {
      const ref = codec.decodeMidgardSpendInputItem(row.outref);
      txId = toHex(ref.txId);
      index = ref.outputIndex;
    } catch {
      // Leave the pair null; outRefHex still identifies the entry.
    }
    try {
      const output = codec.decodeMidgardTxOutput(Buffer.from(row.output));
      return {
        txId,
        index,
        outRefHex,
        value: toValueView(output.value),
        hasDatum: output.datum !== undefined,
        hasScriptRef: output.script_ref !== undefined,
        decodeError: null,
      };
    } catch (err) {
      return {
        txId,
        index,
        outRefHex,
        value: null,
        hasDatum: false,
        hasScriptRef: false,
        decodeError: err instanceof Error ? err.message : String(err),
      };
    }
  });
}


export type SafeDecode =
  | { transaction: TransactionView; error: null }
  | { transaction: null; error: string };

/**
 * Decode without throwing — for list/multi contexts (a block's txs, an address
 * history) where one undecodable tx must not fail the whole response.
 */
export async function decodeTransactionSafe(
  txBytes: Uint8Array,
  options?: DecodeOptions,
): Promise<SafeDecode> {
  try {
    return { transaction: await decodeTransaction(txBytes, undefined, options), error: null };
  } catch (err) {
    return {
      transaction: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
