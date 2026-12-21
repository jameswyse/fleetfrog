import { randomUUID } from "node:crypto";

import { Effect, Layer, Schema, Stream, SubscriptionRef } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { RpcSerialization, RpcServer } from "effect/rpc";
import { SqlClient } from "effect/sql";

import { clientPath } from "@fleetfrog/protocol/dashboard/clientApi";
import {
  ClientRpcs,
  CurrentCaller,
  Denied,
  EditRejection,
  LiveProjects,
  ProjectsUnavailable,
} from "@fleetfrog/protocol/dashboard/clientRpcs";

import { FleetFeed } from "../catalogue/fleetFeed.ts";
import {
  approveSource,
  checkHistoryAccess,
  listReceipts,
  listSources,
  moveSession,
  permitHistory,
  purgeCount,
  purgeSession,
  stopSource,
} from "../history/manageHistory.ts";
import { readSession, readSessions, readUsage, searchHistory } from "../history/readHistory.ts";
import { isCrossOrigin } from "../http/isCrossOrigin.ts";
import { diagnostic } from "../hubTracing.ts";
import { rpcStorage, streamStorage } from "../persistence/storageFailure.ts";
import { historyProjects, selectedProjectsExist } from "../projects/projectAccess.ts";
import { manageDirectory, readDirectory } from "../projects/projectDirectory.ts";
import { projectSnapshot } from "../projects/projectSnapshot.ts";
import { ProjectStore, type EditFailure } from "../projects/projectStore.ts";
import { ClientAuthenticationLive, requireOwner } from "./clientAuthentication.ts";
import { issueGrant, updateGrant, revokeGrant, listGrants } from "./clientGrants.ts";

import type { ProjectSelection } from "@fleetfrog/protocol/dashboard/clientGrants";
import type { DirectoryChange } from "@fleetfrog/protocol/dashboard/projectDirectory";
import type { UserId } from "@fleetfrog/protocol/domain/user";
import type { ProjectCommand } from "@fleetfrog/protocol/projects";

const denied = new Denied();

function rejection(error: EditFailure) {
  switch (error._tag) {
    case "ProjectsUnavailable":
      return error;
    case "CommandIdReused":
      return EditRejection.cases.CommandIdReused.make({});
    case "RevisionConflict":
      return EditRejection.cases.RevisionConflict.make({
        expected: error.expected,
        actual: error.actual,
      });
    case "ProjectNotVisible":
      return EditRejection.cases.ProjectNotVisible.make({ projectId: error.projectId });
    case "ProjectMissing":
      return EditRejection.cases.ProjectMissing.make({ projectId: error.projectId });
    case "DuplicateLink":
      return EditRejection.cases.DuplicateLink.make({ linkId: error.linkId });
    case "LinkMissing":
      return EditRejection.cases.LinkMissing.make({ linkId: error.linkId });

    default: {
      const _exhaustive: never = error;

      return _exhaustive;
    }
  }
}

const equivalent = Schema.toEquivalence(LiveProjects);

const handlers = ClientRpcs.toLayer(
  Effect.gen(function* () {
    const store = yield* ProjectStore;
    const feed = yield* FleetFeed;
    const sql = yield* SqlClient.SqlClient;
    const changes = yield* SubscriptionRef.make<UserId | null>(null);
    const notify = (owner: UserId) => SubscriptionRef.set(changes, owner);

    const edit = Effect.fnUntraced(function* (command: ProjectCommand) {
      const caller = yield* CurrentCaller;

      return yield* store.execute(caller, command).pipe(
        rpcStorage,
        Effect.mapError((error) =>
          error._tag === "Denied" || error._tag === "StorageUnavailable" ? error : rejection(error),
        ),
        Effect.timeoutOrElse({
          duration: "10 seconds",
          orElse: () => Effect.fail(new ProjectsUnavailable()),
        }),
      );
    });

    const arrange = (change: DirectoryChange) =>
      requireOwner.pipe(
        Effect.flatMap((caller) =>
          manageDirectory(caller, change).pipe(Effect.ensuring(notify(caller.owner))),
        ),
        rpcStorage,
      );

    const read = <A, E>(
      run: (reader: {
        owner: UserId;
        projects: ProjectSelection;
      }) => Effect.Effect<A | null, E, SqlClient.SqlClient>,
    ) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const caller = yield* CurrentCaller;
            const projects = yield* caller.history;
            yield* checkHistoryAccess();
            const result = yield* run({ owner: caller.owner, projects });

            if (result === null) {
              return yield* denied;
            }

            return result;
          }),
        )
        .pipe(rpcStorage);

    const manage = <A, E>(
      run: (owner: UserId) => Effect.Effect<A, E, SqlClient.SqlClient>,
      intent: "read" | "write" = "write",
    ) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const caller = yield* requireOwner;

            if (intent === "write") {
              yield* caller.write;
            }

            yield* checkHistoryAccess();

            return yield* run(caller.owner);
          }),
        )
        .pipe(rpcStorage);

    return ClientRpcs.of({
      ReadProjects: () =>
        Effect.gen(function* () {
          const caller = yield* CurrentCaller;
          const saved = yield* store.list(caller.owner);
          const fleet = yield* feed.current;

          return projectSnapshot(saved, fleet, yield* caller.projects);
        }).pipe(rpcStorage),
      WatchProjects: () =>
        Stream.unwrap(
          Effect.gen(function* () {
            const caller = yield* CurrentCaller;
            const { owner } = caller;

            const updates = SubscriptionRef.changes(changes).pipe(
              Stream.zipWithIndex,
              Stream.filter(([id, index]) => index === 0 || id === owner),
            );

            return Stream.zipLatestAll(store.watch(owner), feed.watch, updates).pipe(
              Stream.mapEffect(
                Effect.fnUntraced(function* ([saved, fleet]) {
                  const directory = caller._tag === "Owner" ? yield* readDirectory(owner) : null;

                  return { ...projectSnapshot(saved, fleet, yield* caller.projects), directory };
                }),
              ),
              Stream.changesWith(equivalent),
              streamStorage,
            );
          }),
        ),
      Create: (input) => edit({ ...input, _tag: "Create" }),
      Rename: (input) => edit({ ...input, _tag: "Rename" }),
      Delete: (input) => edit({ ...input, _tag: "Delete" }),
      Link: (input) => edit({ ...input, _tag: "Link" }),
      Correct: (input) => edit({ ...input, _tag: "Correct" }),
      Unlink: (input) => edit({ ...input, _tag: "Unlink" }),
      AddReference: (input) => edit({ ...input, _tag: "AddReference" }),
      EditReference: (input) => edit({ ...input, _tag: "EditReference" }),
      RemoveReference: (input) => edit({ ...input, _tag: "RemoveReference" }),
      CreateGroup: (input) => arrange({ ...input, _tag: "CreateGroup" }),
      EditGroup: (input) => arrange({ ...input, _tag: "EditGroup" }),
      DeleteGroup: (input) => arrange({ ...input, _tag: "DeleteGroup" }),
      SetAppearance: (input) => arrange({ ...input, _tag: "SetAppearance" }),
      ListGrants: () =>
        requireOwner.pipe(
          Effect.flatMap(({ owner }) => listGrants(owner)),
          rpcStorage,
        ),
      IssueGrant: (input) =>
        requireOwner.pipe(
          Effect.flatMap((caller) =>
            issueGrant(caller, {
              id: randomUUID(),
              label: null,
              access: input.access,
              projects: "all",
            }),
          ),
          rpcStorage,
        ),
      IssueReader: (input) =>
        requireOwner.pipe(
          Effect.flatMap((caller) => issueGrant(caller, { ...input, access: "read" })),
          rpcStorage,
        ),
      Update: (input) =>
        requireOwner.pipe(
          Effect.flatMap((caller) =>
            updateGrant(caller, { ...input, _tag: "Update" }).pipe(
              Effect.ensuring(notify(caller.owner)),
            ),
          ),
          rpcStorage,
        ),
      Revoke: (input) =>
        requireOwner.pipe(
          Effect.flatMap((caller) =>
            revokeGrant(caller, { ...input, _tag: "Revoke" }).pipe(
              Effect.ensuring(notify(caller.owner)),
            ),
          ),
          rpcStorage,
        ),
      Sessions: (input) => read((reader) => readSessions(reader, { ...input, _tag: "Sessions" })),
      Usage: (input) => read((reader) => readUsage(reader, { ...input, _tag: "Usage" })),
      Search: (input) => read((reader) => searchHistory(reader, { ...input, _tag: "Search" })),
      Session: (input) => read((reader) => readSession(reader, { ...input, _tag: "Session" })),
      Sources: () => manage(listSources, "read"),
      Receipts: () => manage(listReceipts, "read"),
      PurgeCount: () => manage(purgeCount, "read"),
      Stop: (input) => manage((owner) => stopSource(owner, { ...input, _tag: "Stop" })),
      Purge: (input) => manage((owner) => purgeSession(owner, { ...input, _tag: "Purge" })),
      Permit: (input) => manage((owner) => permitHistory(owner, { ...input, _tag: "Permit" })),
      Approve: (input) =>
        Effect.gen(function* () {
          yield* requireOwner;
          yield* store.available;
          const fleet = yield* feed.fresh;

          return yield* manage((owner) =>
            Effect.gen(function* () {
              const projects = projectSnapshot(yield* historyProjects(owner), fleet, "all");

              return yield* approveSource(owner, { ...input, _tag: "Approve" }, projects);
            }),
          );
        }).pipe(rpcStorage),
      Move: (input) =>
        Effect.gen(function* () {
          yield* requireOwner;
          yield* store.available;

          return yield* manage((owner) =>
            Effect.gen(function* () {
              if (!(yield* selectedProjectsExist(owner, [input.project]))) {
                return yield* denied;
              }

              return yield* moveSession(owner, { ...input, _tag: "Move" });
            }),
          );
        }),
    });
  }),
);

export const ClientServer = Layer.effectDiscard(
  Effect.gen(function* () {
    const router = yield* HttpRouter.HttpRouter;

    const serve = yield* RpcServer.toHttpEffect(ClientRpcs, {
      disableFatalDefects: true,
      streamBufferSize: 1,
      onInvalidRequest: () =>
        Effect.annotateCurrentSpan("fleetfrog.outcome", "Invalid").pipe(
          Effect.withSpan("Client.request", diagnostic("historyRequest")),
        ),
    });

    yield* router.add(
      "POST",
      clientPath,
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;

        if (
          isCrossOrigin(request) ||
          request.headers["content-type"]?.split(";")[0] !== "application/x-ndjson"
        ) {
          return HttpServerResponse.empty({ status: 403 });
        }

        return HttpServerResponse.setHeaders(yield* serve, {
          "cache-control": "no-store",
          "x-accel-buffering": "no",
        });
      }),
    );
  }),
).pipe(Layer.provide([handlers, ClientAuthenticationLive, RpcSerialization.layerNdjson]));
