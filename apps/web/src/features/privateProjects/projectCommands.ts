import { Effect, Schedule, Schema, Stream } from "effect";
import { Command, Query } from "effect/ui";

import { OwnerClient } from "#/rpc/OwnerClient.ts";
import { Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { DirectoryChange } from "@fleetfrog/protocol/dashboard/projectDirectory";
import { ProjectCommand } from "@fleetfrog/protocol/projects";

import { Message, Snapshot } from "./directoryModel.ts";

export class LiveProjects extends Query.StreamService<LiveProjects>()("Projects/watch", {
  args: { owner: Schema.String, visit: Schema.Int },
  success: Schema.NullOr(Snapshot),
  error: Denied,
  idleTimeToLive: 0,
}) {
  static readonly layer = this.toLayer(
    Effect.map(OwnerClient, (api) => ({ owner }) => {
      return api.watch(owner).pipe(
        Stream.mapEffect(({ directory, ...snapshot }) =>
          directory ? Effect.succeed({ ...snapshot, directory }) : Effect.fail(new Denied()),
        ),
        Stream.catchTags({
          ProjectsUnavailable: () => Stream.succeed(null),
          StorageUnavailable: () => Stream.succeed(null),
          ConnectionFailed: () => Stream.succeed(null),
        }),
        Stream.repeat(Schedule.spaced("3 seconds")),
        Stream.map(
          (snapshot) =>
            snapshot && {
              ...snapshot,
              projects: snapshot.projects.toSorted(
                (a, b) => a.name.localeCompare(b.name) || a.projectId.localeCompare(b.projectId),
              ),
            },
        ),
      );
    }),
  );
}

export class Save extends Command.Service<Save>()("Projects/save", {
  args: { owner: Schema.String, command: ProjectCommand },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      OwnerClient,
      (api) =>
        ({ owner, command }) =>
          api.save(owner, command).pipe(
            Effect.match({
              onSuccess: (receipt) => Message.Committed({ receipt }),
              onFailure: (error) => Message.Failed({ command, error }),
            }),
          ),
    ),
  );
}
export class Arrange extends Command.Service<Arrange>()("Projects/arrange", {
  args: { owner: Schema.String, change: DirectoryChange },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      OwnerClient,
      (api) =>
        ({ owner, change }) =>
          api.arrange(owner, change).pipe(
            Effect.match({
              onSuccess: Message.SavedDirectory,
              onFailure: (error) => Message.FailedDirectory({ error }),
            }),
          ),
    ),
  );
}
