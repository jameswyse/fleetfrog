import { Effect, Schema } from "effect";
import { Command, Query } from "effect/ui";

import { Hub, watchResult } from "#/rpc/Hub.ts";
import { DiskUseState } from "@fleetfrog/protocol/domain/diskUse";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

export class LiveDiskUse extends Query.StreamService<LiveDiskUse>()("web/LiveDiskUse", {
  args: { machineId: MachineId },
  success: watchResult(DiskUseState),
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ machineId }) =>
          hub.watch((client) => client.WatchDiskUse({ machineId })),
    ),
  );
}

export class ChangeMeasuring extends Command.Service<ChangeMeasuring>()("web/ChangeMeasuring", {
  args: {
    machineId: MachineId,
    change: Schema.Literals(["MeasureDiskUse", "StopMeasuringDiskUse"]),
  },
  success: Schema.Struct({ problem: Schema.NullOr(Schema.String) }),
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ machineId, change }) =>
          hub
            .write((client) => client[change]({ machineId }), {
              task: change === "MeasureDiskUse" ? "measure disk use" : "stop measuring disk use",
            })
            .pipe(
              Effect.match({
                onSuccess: () => ({ problem: null }),
                onFailure: ({ message }) => ({ problem: message }),
              }),
            ),
    ),
  );
}
