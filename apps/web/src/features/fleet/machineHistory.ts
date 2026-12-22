import { DateTime, Duration, Effect, Schema } from "effect";
import { Query } from "effect/ui";

import { Hub, HubRequestFailed, HubRequestUnconfirmed } from "#/rpc/Hub.ts";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import {
  MachineReadings,
  ReadingRange,
  readingRanges,
} from "@fleetfrog/protocol/domain/machineReading";

export const MachineHistory = Schema.Struct({ range: ReadingRange, ...MachineReadings.fields });
export type MachineHistory = typeof MachineHistory.Type;

export const stepOf = (at: DateTime.Utc, range: ReadingRange) =>
  Math.floor(DateTime.toEpochMillis(at) / Duration.toMillis(readingRanges[range].step));

export class ReadMachineHistory extends Query.Service<ReadMachineHistory>()(
  "web/ReadMachineHistory",
  {
    args: {
      machineId: MachineId,
      range: ReadingRange,
      latestStep: Schema.Int,
      attempt: Schema.Int,
    },
    success: MachineHistory,
    error: Schema.Union([HubRequestFailed, HubRequestUnconfirmed]),
    staleTime: "Infinity",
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
