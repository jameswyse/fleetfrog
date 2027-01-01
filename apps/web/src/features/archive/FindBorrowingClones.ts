import { Effect, Schema } from "effect";
import { Command } from "effect/ui";

import { Hub, HubRequestError } from "#/rpc/Hub.ts";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { CappedNames } from "@fleetfrog/protocol/domain/trash";

export class FindBorrowingClones extends Command.Service<FindBorrowingClones>()(
  "web/FindBorrowingClones",
  {
    args: { machineId: MachineId, path: Schema.String },
    success: Schema.NullOr(CappedNames),
    error: HubRequestError,
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(Hub, (hub) => (input) => hub.request((client) => client.FindBorrowingClones(input))),
  );
}
