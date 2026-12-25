import { Order } from "effect";

import type {
  TailscaleDevice,
  TailscaleNodeId,
  TailscaleStatus,
} from "@fleetfrog/protocol/domain/tailscale";

import type { Readings } from "./tailscaleReadings.ts";
import type { TailscaleSettings } from "./tailscaleStore.ts";

const byName = Order.mapInput(Order.String, ({ name }: TailscaleDevice) => name);

export function tailscaleStatus(
  { ignored }: TailscaleSettings,
  { reading, failure }: Readings,
  paired: ReadonlySet<TailscaleNodeId>,
): TailscaleStatus {
  const candidates = [...(reading?.devices.values() ?? [])]
    .filter(({ nodeId, canBeAdded }) => canBeAdded && !paired.has(nodeId))
    .toSorted(byName);

  return {
    readAt: reading?.readAt ?? null,
    failure: failure?.message ?? null,
    unpaired: candidates.filter(({ nodeId }) => !ignored.includes(nodeId)),
    ignored: candidates.filter(({ nodeId }) => ignored.includes(nodeId)),
  };
}
