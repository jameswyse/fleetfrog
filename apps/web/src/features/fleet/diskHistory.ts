import { Effect, Schema } from "effect";
import { Command, Component, Query } from "effect/ui";

import { Hub, HubRequestFailed, HubRequestUnconfirmed } from "#/rpc/Hub.ts";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { DiskReadings, readingRanges } from "@fleetfrog/protocol/domain/machineReading";

export class ReadDiskHistory extends Query.Service<ReadDiskHistory>()("web/ReadDiskHistory", {
  args: { machineId: MachineId },
  success: Schema.Array(DiskReadings),
  error: Schema.Union([HubRequestFailed, HubRequestUnconfirmed]),
  staleTime: 0,
  refetchInterval: readingRanges.week.step,
  idleTimeToLive: 0,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ machineId }) =>
          hub.request((client) => client.ReadDiskReadings({ machineId })),
    ),
  );
}

export const refreshDiskHistory = Command.make("web/RefreshDiskHistory", {}, () =>
  ReadDiskHistory.invalidate().pipe(Effect.as(Component.noop)),
);
