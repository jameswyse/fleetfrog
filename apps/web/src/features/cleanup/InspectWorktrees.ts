import { Effect, Schema } from "effect";
import { Command } from "effect/ui";

import { Hub } from "#/rpc/Hub.ts";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { InspectionResult } from "@fleetfrog/protocol/domain/trash";

import { inspectCheckout } from "./InspectCheckout.ts";

export const Worktrees = Schema.Array(
  Schema.Struct({
    mainPath: Schema.String,
    path: Schema.String,
    branch: Schema.String,
    sha: Schema.String,
  }),
);

export const Inspections = Schema.ReadonlyMap(Schema.String, InspectionResult);

export class InspectWorktrees extends Command.Service<InspectWorktrees>()("web/InspectWorktrees", {
  args: { machineId: MachineId, worktrees: Worktrees },
  success: Inspections,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ machineId, worktrees }) =>
          Effect.forEach(
            worktrees,
            ({ mainPath, path }) =>
              inspectCheckout(hub, { machineId, path: mainPath, worktree: path }).pipe(
                Effect.map((result) => [path, result] as const),
              ),
            { concurrency: 8 },
          ).pipe(Effect.map((results) => new Map(results))),
    ),
  );
}
