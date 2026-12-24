import type { ForcedTxRow } from "@midgard-explorer/contracts";
import { Callout } from "../../components/ui/base/layout";
import { Identifier } from "../../components/ui/domain/identifier";
import { L1TxLink } from "../../components/ui/domain/l1link";

/** Where a transaction came from when its sender forced it through Cardano
 * instead of handing it to the operator. */
export function ForcedOrder({ order }: { order: ForcedTxRow | null | undefined }) {
  if (!order) return null;
  return (
    <div className="mb-4">
      <Callout tone="info" title="Forced through Cardano">
        <p>
          The sender placed this transaction as an order on Cardano, so a block had to take it up.
        </p>
        <dl className="mt-2 flex flex-wrap gap-x-8 gap-y-2">
          {order.tx_order_l1_tx_hash === null ? null : (
            <div>
              <dt className="mg-overline">Order on Cardano</dt>
              <dd>
                <L1TxLink
                  hash={order.tx_order_l1_tx_hash}
                  index={order.tx_order_l1_output_index}
                  destination="cardano"
                  marker={false}
                />
              </dd>
            </div>
          )}
          {order.projected_header_hash === null ? null : (
            <div>
              <dt className="mg-overline">Judged in block</dt>
              <dd>
                <Identifier
                  value={order.projected_header_hash}
                  href={`/block/${order.projected_header_hash}`}
                />
              </dd>
            </div>
          )}
        </dl>
      </Callout>
    </div>
  );
}
