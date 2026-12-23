import { Effect, Schema } from "effect";
import { Command, Component, Query } from "effect/ui";

import { Hub, HubRequestFailed, HubRequestUnconfirmed } from "#/rpc/Hub.ts";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import {
  MachineReadings,
  ReadingRange,
  readingRanges,
} from "@fleetfrog/protocol/domain/machineReading";

export const MachineHistory = Schema.Struct({ range: ReadingRange, ...MachineReadings.fields });
export type MachineHistory = typeof MachineHistory.Type;

export class ReadMachineHistory extends Query.Service<ReadMachineHistory>()(
  "web/ReadMachineHistory",
  {
    args: {
      machineId: MachineId,
      range: ReadingRange,
    },
    success: MachineHistory,
    error: Schema.Union([HubRequestFailed, HubRequestUnconfirmed]),
    staleTime: 0,
    refetchInterval: (_, { range }) => readingRanges[range].step,
    idleTimeToLive: 0,
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ machineId, range }) =>
          hub
            .request((client) => client.ReadMachineReadings({ machineId, range }))
            .pipe(Effect.map((readings) => ({ range, ...readings }))),
    ),
  );
}

export const refreshMachineHistory = Command.make("web/RefreshMachineHistory", {}, () =>
  ReadMachineHistory.invalidate().pipe(Effect.as(Component.noop)),
);
