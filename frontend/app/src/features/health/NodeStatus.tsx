import type { NetworkResponse } from "@midgard-explorer/contracts";
import { FactGroup, FactRow } from "../../components/ui/base/facts";
import { Timestamp } from "../../components/ui/base/timestamp";
import { AdaAmount } from "../../components/ui/domain/amount";
import { BlockRef } from "../../components/ui/domain/blockref";
import { ToneBadge } from "../../components/ui/domain/status";
import { formatDuration } from "../../lib/format";
import { statusOf } from "../../lib/status-registry";

/** What a node's public API says of itself and of the chain: whether it keeps
 * up, how far each stretch of the chain has come, and the rules in force. */
export function NodeStatus({ network }: { network: NetworkResponse }) {
  const { node, protocol } = network;
  return (
    <>
      <FactGroup title="Settlement on Cardano">
        {network.levels.map((level) => (
          <FactRow key={level.status} label={`Newest block: ${statusOf(level.status).label}`}>
            <BlockRef hash={level.header_hash} height={null} copy={false} />
          </FactRow>
        ))}
        <FactRow label="Challenge period">
          {formatDuration(protocol.blockMaturityMs)}
          <span className="text-text-3"> before a block can merge</span>
        </FactRow>
      </FactGroup>

      <FactGroup title="Midgard node">
        <FactRow label="Status">
          <ToneBadge
            tone={node.ready ? "success" : "warning"}
            label={node.ready ? "Ready" : "Not ready"}
            variant="text"
          />
          {node.reasons.length === 0 ? null : (
            <span className="text-text-3"> · {node.reasons.join(", ")}</span>
          )}
        </FactRow>
        {node.live === null ? null : (
          <FactRow label="Unconfirmed transactions">
            {node.live ? "Arriving live from the operator" : "Not arriving; shown once in a block"}
          </FactRow>
        )}
        <FactRow label="Last answered">
          <Timestamp iso={network.observedAt} exact />
        </FactRow>
      </FactGroup>

      <FactGroup title="Protocol">
        <FactRow label="Minimum fee">
          <AdaAmount lovelace={protocol.minFeeB} /> + <AdaAmount lovelace={protocol.minFeeA} />
          <span className="text-text-3"> for each byte</span>
        </FactRow>
        <FactRow label="Bridge waiting time">
          {formatDuration(protocol.eventWaitMs)}
          <span className="text-text-3"> before a block must take up a Cardano order</span>
        </FactRow>
      </FactGroup>
    </>
  );
}
