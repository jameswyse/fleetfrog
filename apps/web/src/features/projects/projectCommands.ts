import { Effect, Function, Queue, Schedule, Schema, Stream } from "effect";
import { Command, Query } from "effect/ui";

import { OwnerClient } from "#/rpc/OwnerClient.ts";
import { Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { DirectoryChange } from "@fleetfrog/protocol/dashboard/projectDirectory";
import { ProjectReceipt } from "@fleetfrog/protocol/projects";

import { Message, Snapshot, ProjectWrite } from "./directoryModel.ts";
import { nextLink } from "./projectEdits.ts";

import type { OwnerConnection } from "#/rpc/OwnerClient.ts";

const tabVisible = Stream.callback<boolean>(
  Effect.fnUntraced(function* (queue) {
    const visibility = yield* Query.Visibility;

    yield* Effect.acquireRelease(
      Effect.sync(() => visibility.subscribe((visible) => Queue.offerUnsafe(queue, visible))),
      (unsubscribe) => Effect.sync(unsubscribe),
    );

    yield* Queue.offer(queue, visibility.get());
  }),
);

export class LiveProjects extends Query.StreamService<LiveProjects>()("Projects/watch", {
  args: { owner: Schema.String },
  success: Schema.NullOr(Snapshot),
  error: Denied,
  idleTimeToLive: 0,
}) {
  static readonly layer = this.toLayer(
    Effect.map(OwnerClient, (api) => ({ owner }) => {
      const updates = api.watch(owner).pipe(
        Stream.mapEffect(({ directory, ...snapshot }) =>
          directory ? Effect.succeed({ ...snapshot, directory }) : Effect.fail(new Denied()),
        ),
        Stream.catchTags({
          ProjectsUnavailable: () => Stream.succeed(null),
          StorageUnavailable: () => Stream.succeed(null),
          ConnectionFailed: () => Stream.succeed(null),
        }),
        Stream.repeat(Schedule.spaced("3 seconds")),
      );

      return tabVisible.pipe(
        Stream.switchMap((visible) =>
          visible ? updates : Stream.takeUntil(updates, (snapshot) => snapshot !== null),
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

function save(client: OwnerConnection, write: ProjectWrite): Effect.Effect<Message, Message> {
  return client.save(write.command).pipe(
    Effect.mapError((error) => Message.Failed({ ...write, error })),
    Effect.flatMap((receipt): Effect.Effect<Message, Message> => {
      if (write.appearance && receipt.status !== "Unchanged") {
        return arrange(client, write.appearance, receipt);
      }

      const next = write.remaining && nextLink(receipt.projectId, write.remaining);

      return next ? save(client, next) : Effect.succeed(Message.Committed({ receipt }));
    }),
  );
}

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
