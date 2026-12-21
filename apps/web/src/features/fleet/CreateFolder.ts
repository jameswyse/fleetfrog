import { Effect, Schema, Queue, Stream } from "effect";
import { Command, UiSchema } from "effect/ui";

import { Hub } from "#/rpc/Hub.ts";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { save, SaveState } from "../settings/useAutoSave.ts";

import type { HubRequestError } from "#/rpc/Hub.ts";
import type { Machine } from "@fleetfrog/protocol/domain/fleet";

export function canCreate(machine: Machine, tier: "git" | "cleanup") {
  const { connection } = machine;

  return connection._tag === "Online" && connection.capabilities.allowedTiers.includes(tier);
}

export const Creation = UiSchema.TaggedEnum({
  Creating: {},
  Created: {},
  Failed: { message: Schema.String },
});

export const FolderCreation = Schema.Struct({ path: Schema.String, creation: Creation });

const createFolder = Effect.fn("CreateFolder")(function* (
  hub: Hub["Service"],
  machineId: MachineId,
  path: string,
) {
  const creation = yield* hub
    .request((client) => client.CreateRepositoryFolder({ machineId, path }))
    .pipe(
      Effect.match({
        onFailure: (error) =>
          Creation.Failed({
            message:
              error._tag === "HubRequestFailed"
                ? "Couldn't create it. " + error.message
                : error.message,
          }),
        onSuccess: (result) =>
          result._tag === "Failed"
            ? Creation.Failed({ message: "Couldn't create it. " + result.message })
            : Creation.Created(),
      }),
    );

  return { path, creation };
});

const FolderProgress = UiSchema.TaggedEnum({
  FinishedSaving: { state: SaveState, creating: Schema.NullOr(Schema.String) },
  FinishedCreation: FolderCreation.fields,
});

export function saveFolder(
  hub: Hub["Service"],
  machineId: MachineId,
  request: Effect.Effect<void, HubRequestError>,
  create: string | null,
) {
  return Stream.callback<typeof FolderProgress.Type>((queue) =>
    Effect.gen(function* () {
      const state = yield* save(request);
      const creating = state._tag === "Saved" ? create : null;
      yield* Queue.offer(queue, FolderProgress.FinishedSaving({ state, creating }));

      if (creating !== null) {
        const result = yield* createFolder(hub, machineId, creating);
        yield* Queue.offer(queue, FolderProgress.FinishedCreation(result));
      }

      yield* Queue.end(queue);
    }).pipe(Effect.uninterruptible),
  );
}

export class CreateFolder extends Command.Service<CreateFolder>()("web/CreateFolder", {
  args: { machineId: MachineId, path: Schema.String },
  success: FolderCreation,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ machineId, path }) =>
          createFolder(hub, machineId, path),
    ),
  );
}
