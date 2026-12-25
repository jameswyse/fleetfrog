import { Effect, Schema, Ref, Result, Queue, Stream } from "effect";
import { Command, UiSchema } from "effect/ui";

import { Hub, HubRequestFailed } from "#/rpc/Hub.ts";
import { save, saveFailure, SaveState } from "#/ui/SaveState.ts";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import type { DashboardClient, DashboardError } from "#/rpc/dashboardClient.ts";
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

export const FolderAttempt = Schema.Struct({ path: Schema.String, attempt: Schema.Int });
export const FolderCreation = Schema.Struct({ ...FolderAttempt.fields, creation: Creation });

function creationResult(result: Result.Result<void, HubRequestError>) {
  if (Result.isFailure(result)) {
    const error = result.failure;

    return Creation.Failed({
      message:
        error._tag === "HubRequestFailed" ? "Couldn't create it. " + error.message : error.message,
    });
  }

  return Creation.Created();
}

const createFolder = (client: DashboardClient, machineId: MachineId, path: string) =>
  client
    .CreateRepositoryFolder({ machineId, path })
    .pipe(
      Effect.flatMap((outcome) =>
        outcome._tag === "Failed"
          ? Effect.fail(new HubRequestFailed({ message: outcome.message }))
          : Effect.void,
      ),
    );

const FolderProgress = UiSchema.TaggedEnum({
  FinishedSaving: { state: SaveState, creating: Schema.NullOr(FolderAttempt) },
  FinishedCreation: FolderCreation.fields,
});

export function saveFolder(
  hub: Pick<Hub["Service"], "write">,
  machineId: MachineId,
  request: (client: DashboardClient) => Effect.Effect<void, DashboardError>,
  create: typeof FolderAttempt.Type | null,
) {
  if (create === null) {
    return Stream.fromEffect(save(hub.write(request))).pipe(
      Stream.map((state) => FolderProgress.FinishedSaving({ state, creating: null })),
    );
  }

  return Stream.callback<typeof FolderProgress.Type>((queue) =>
    Effect.gen(function* () {
      const creating = yield* Ref.make(false);

      const result = yield* hub
        .write(
          (client) =>
            Effect.gen(function* () {
              yield* request(client);
              yield* Ref.set(creating, true);
              yield* Queue.offer(
                queue,
                FolderProgress.FinishedSaving({ state: SaveState.Saved(), creating: create }),
              );

              yield* createFolder(client, machineId, create.path);
            }),
          { task: "set up the folder" },
        )
        .pipe(Effect.result);

      if (Result.isFailure(result) && !(yield* Ref.get(creating))) {
        const state = saveFailure(result.failure);
        yield* Queue.offer(queue, FolderProgress.FinishedSaving({ state, creating: null }));
      } else {
        yield* Queue.offer(
          queue,
          FolderProgress.FinishedCreation({ ...create, creation: creationResult(result) }),
        );
      }

      yield* Queue.end(queue);
    }),
  );
}

export class CreateFolder extends Command.Service<CreateFolder>()("web/CreateFolder", {
  args: { machineId: MachineId, ...FolderAttempt.fields },
  success: FolderCreation,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ machineId, path, attempt }) =>
          hub
            .write((client) => createFolder(client, machineId, path), { task: "create the folder" })
            .pipe(
              Effect.result,
              Effect.map((result) => ({ path, attempt, creation: creationResult(result) })),
            ),
    ),
  );
}
