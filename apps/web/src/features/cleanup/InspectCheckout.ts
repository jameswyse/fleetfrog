import { Effect, Schema } from "effect";
import { Command } from "effect/ui";

import { Hub } from "#/rpc/Hub.ts";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { InspectionResult } from "@fleetfrog/protocol/domain/trash";

const Target = Schema.Struct({
  machineId: MachineId,
  path: Schema.String,
  worktree: Schema.NullOr(Schema.String),
  localOnly: Schema.optionalKey(Schema.Boolean),
});

export function inspectCheckout(hub: Hub["Service"], input: typeof Target.Type) {
  return hub
    .request((client) => client.InspectCheckout(input))
    .pipe(
      Effect.catch((error) =>
        Effect.succeed(InspectionResult.cases.Failed.make({ message: error.message })),
      ),
    );
}

export class InspectCheckout extends Command.Service<InspectCheckout>()("web/InspectCheckout", {
  args: Target.fields,
  success: InspectionResult,
}) {
  static readonly layer = this.toLayer(
    Effect.map(Hub, (hub) => (input) => inspectCheckout(hub, input)),
  );
}
