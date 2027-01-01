import { Effect, Function, Predicate, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Query } from "effect/ui";

import { Hub } from "#/rpc/Hub.ts";
import { OwnerClient } from "#/rpc/OwnerClient.ts";
import { tabVisible } from "#/rpc/tabVisible.ts";
import { Conflict, Denied, ProjectsUnavailable } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { DirectoryChange } from "@fleetfrog/protocol/dashboard/projectDirectory";
import { iconHeader, iconVersion } from "@fleetfrog/protocol/domain/savedIcon";
import { ProjectReceipt } from "@fleetfrog/protocol/projects";

import { Message, Snapshot, ProjectWrite } from "./directoryModel.ts";
import { nextLink } from "./projectEdits.ts";

import type { OwnerConnection } from "#/rpc/OwnerClient.ts";

export class LiveProjects extends Query.StreamService<LiveProjects>()("Projects/watch", {
  args: { owner: Schema.String },
  success: Schema.NullOr(Snapshot),
  error: Denied,
  idleTimeToLive: 0,
}) {
  static readonly layer = this.toLayer(
    Effect.map(Hub, (hub) => ({ owner }) => {
      const disconnected = hub.fleet.pipe(
        Stream.filter(({ status }) => status !== "Connecting" && status !== "Live"),
        Stream.as(null),
      );

      const updates = hub
        .watch((client) =>
          client
            .WatchProjects(
              {},
              { headers: { [iconHeader]: iconVersion, "x-fleetfrog-owner": owner } },
            )
            .pipe(
              Stream.catchTags({
                ProjectsUnavailable: () => Stream.succeed(null),
                Denied: (denied) => Stream.succeed(denied),
              }),
            ),
        )
        .pipe(
          Stream.mapEffect((update) => {
            if (update._tag === "Failed" || update.value === null) {
              return Effect.succeed(null);
            }

            if (update.value instanceof Denied) {
              return Effect.fail(update.value);
            }

            const { directory, ...snapshot } = update.value;

            return directory === null
              ? Effect.fail(new Denied())
              : Effect.succeed({ ...snapshot, directory });
          }),
          Stream.merge(disconnected),
        );

      return tabVisible.pipe(
        Stream.switchMap((visible) =>
          visible ? updates : Stream.takeUntil(updates, Predicate.isNotNull),
        ),
        Stream.map(
          (snapshot) =>
            snapshot && {
              ...snapshot,
              projects: snapshot.projects.toSorted(
                (a, b) => a.name.localeCompare(b.name) || a.projectId.localeCompare(b.projectId),
              ),
            },
        ),
        Stream.mapAccum(Function.constant<Snapshot | null>(null), (last, snapshot) =>
          snapshot === null && last !== null ? [last, []] : [snapshot, [snapshot]],
        ),
      );
    }),
  );
}

function arrange(client: OwnerConnection, change: DirectoryChange, receipt?: ProjectReceipt) {
  const saved = receipt ? { receipt } : {};

  return client.arrange(change).pipe(
    Effect.mapBoth({
      onSuccess: ({ revision }) => Message.SavedDirectory({ revision, ...saved }),
      onFailure: (error) => Message.FailedDirectory({ error, ...saved }),
    }),
  );
}

type SaveFailure = Extract<Message, { readonly _tag: "Failed" | "FailedDirectory" }>;

function save(client: OwnerConnection, write: ProjectWrite): Effect.Effect<Message, SaveFailure> {
  return client.save(write.command).pipe(
    Effect.mapError((error) => Message.Failed({ ...write, error })),
    Effect.flatMap((receipt): Effect.Effect<Message, SaveFailure> => {
      if ("appearance" in write.command) {
        const revision = receipt.directoryRevision;

        if (Predicate.isNotNullish(revision)) {
          return Effect.succeed(Message.SavedDirectory({ revision, receipt }));
        }

        const error = revision === null ? new Conflict() : new ProjectsUnavailable();

        return Effect.fail(Message.FailedDirectory({ error, receipt }));
      }

      const next = write.remaining && nextLink(receipt.projectId, write.remaining);

      return next
        ? save(client, next)
        : Effect.succeed(
            Message.Committed({ receipt, orderedServices: write.command._tag === "OrderServices" }),
          );
    }),
  );
}

const reopen = Command.make("Projects/reopen", {}, () =>
  LiveProjects.invalidate().pipe(Effect.as(Component.noop)),
);

export const reopenRefused = (projects: AsyncResult.AsyncResult<unknown, unknown>) =>
  AsyncResult.isFailure(projects) ? [reopen.make({})] : [];

export class Save extends Command.Service<Save>()("Projects/save", {
  args: { owner: Schema.String, ...ProjectWrite.fields },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      OwnerClient,
      (api) =>
        ({ owner, ...write }) =>
          api.write(owner, (client) => save(client, write)).pipe(Effect.catch(Effect.succeed)),
    ),
  );
}

export class Arrange extends Command.Service<Arrange>()("Projects/arrange", {
  args: {
    owner: Schema.String,
    change: DirectoryChange,
    receipt: Schema.optionalKey(ProjectReceipt),
  },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      OwnerClient,
      (api) =>
        ({ owner, change, receipt }) =>
          api
            .write(owner, (client) => arrange(client, change, receipt))
            .pipe(Effect.catch(Effect.succeed)),
    ),
  );
}
