import { Effect, Layer, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";

import { GrantRequest } from "@fleetfrog/protocol/dashboard/clientGrants";
import { HistoryChange, ManageHistory } from "@fleetfrog/protocol/dashboard/history";
import { DirectoryRead, DirectoryChange } from "@fleetfrog/protocol/dashboard/projectDirectory";
import { HistoryRead } from "@fleetfrog/protocol/domain/history";
import { ProjectCommand, ProjectError } from "@fleetfrog/protocol/projects";

import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { approveSource, checkHistoryAccess, manageHistory } from "../history/manage.ts";
import { readHistory } from "../history/read.ts";
import { isCrossOrigin } from "../http/sameOrigin.ts";
import { diagnostic } from "../hubTracing.ts";
import {
  logStorageFailure,
  redactTransactionDefects,
  type StorageError,
} from "../persistence/storageFailure.ts";
import { ActiveProjects } from "./active.ts";
import { authorize, manageGrants, signedIn } from "./clientGrants.ts";
import { forgetAppearance, manageDirectory } from "./directory.ts";
import { snapshot } from "./snapshot.ts";
import { ProjectStore } from "./store.ts";

const denied = new ProjectError({ reason: "Denied" });
const unavailable = new ProjectError({ reason: "Unavailable" });
const invalid = new ProjectError({ reason: "Invalid" });

function post<A, R>(
  path: `/${string}`,
  operation: string,
  trace: ReturnType<typeof diagnostic> | undefined,
  handler: (
    request: HttpServerRequest.HttpServerRequest,
  ) => Effect.Effect<A, ProjectError | StorageError, R>,
) {
  return HttpRouter.add(
    "POST",
    path,
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;

      if (
        isCrossOrigin(request) ||
        request.headers["content-type"]?.split(";")[0] !== "application/json"
      ) {
        return yield* denied;
      }

      const result = yield* handler(request);

      return HttpServerResponse.jsonUnsafe(result, { headers: { "cache-control": "no-store" } });
    }).pipe(
      redactTransactionDefects,
      Effect.catchTag(["SqlError", "SchemaError"], (error) =>
        logStorageFailure(error).pipe(Effect.andThen(Effect.fail(unavailable))),
      ),
      Effect.tapError((error) => Effect.annotateCurrentSpan("fleetfrog.outcome", error.reason)),
      Effect.withSpan(operation, trace),
      Effect.catch(({ reason }) =>
        Effect.succeed(
          HttpServerResponse.empty({
            status: { Invalid: 400, Denied: 403, Conflict: 409, Unavailable: 503 }[reason],
          }),
        ),
      ),
    ),
  );
}

const grants = post(
  "/rpc/projects/grants",
  "Projects.grant",
  undefined,
  Effect.fnUntraced(function* (request) {
    const change = yield* HttpServerRequest.schemaBodyJson(GrantRequest, {
      onExcessProperty: "error",
    }).pipe(Effect.mapError(() => invalid));

    return yield* manageGrants(request, change);
  }),
);

const history = post(
  "/rpc/history",
  "History.request",
  diagnostic("historyRequest"),
  Effect.fnUntraced(
    function* (request) {
      if (
        request.headers["x-fleetfrog-owner"] !== undefined &&
        request.headers["x-fleetfrog-history-tools"] !== "1"
      ) {
        return yield* denied;
      }

      const input = yield* HttpServerRequest.schemaBodyJson(
        Schema.Union([HistoryRead, ManageHistory]),
        {
          onExcessProperty: "error",
        },
      ).pipe(Effect.mapError(() => invalid));

      const read = Schema.is(HistoryRead)(input);

      if (read) {
        yield* Effect.annotateCurrentSpan("history.read", input._tag);
      }

      if (request.headers.authorization !== undefined && Schema.is(ManageHistory)(input)) {
        return yield* denied;
      }

      const sql = yield* SqlClient.SqlClient;

      const prepared =
        input._tag === "Approve" || input._tag === "Move"
          ? yield* Effect.gen(function* () {
              const owner = yield* signedIn(request);
              const store = yield* ProjectStore;

              if (input._tag === "Move") {
                if (!(yield* store.exists(owner, input.project))) {
                  return yield* denied;
                }

                return { owner, operation: manageHistory(owner, input) };
              }

              const saved = yield* store.forHistory(owner);
              const projects = snapshot(saved, yield* FleetFeed.use((feed) => feed.current), "all");

              return { owner, operation: approveSource(owner, input, projects) };
            })
          : null;

      return yield* sql.withTransaction(
        Effect.gen(function* () {
          const reader = Schema.is(HistoryChange)(input)
            ? { owner: yield* signedIn(request, "write"), projects: "all" as const }
            : yield* authorize(request, "history");

          const { owner } = reader;

          yield* checkHistoryAccess();

          if (input._tag === "Approve" || input._tag === "Move") {
            if (prepared?.owner !== owner) {
              return yield* denied;
            }

            return yield* prepared.operation;
          }

          if (read) {
            const result = yield* readHistory(reader, input);

            if (!result) {
              return yield* denied;
            }

            return result;
          }

          return yield* manageHistory(owner, input);
        }),
      );
    },

    Effect.withTracerEnabled(false),
  ),
);

const directory = post(
  "/rpc/projects/directory",
  "Projects.directory",
  undefined,
  Effect.fnUntraced(function* (request) {
    const input = yield* HttpServerRequest.schemaBodyJson(
      Schema.Union([DirectoryRead, DirectoryChange]),
      { onExcessProperty: "error" },
    ).pipe(Effect.mapError(() => invalid));

    return yield* manageDirectory(request, input);
  }),
);

const operations = post(
  "/rpc/projects",
  "Projects.operation",
  diagnostic("step"),
  Effect.fnUntraced(function* (request) {
    const input = yield* HttpServerRequest.schemaBodyJson(Schema.NullOr(ProjectCommand), {
      onExcessProperty: "error",
    }).pipe(Effect.mapError(() => invalid));

    const store = yield* ProjectStore;

    if (input?._tag === "Delete") {
      if (request.headers.authorization !== undefined) {
        return yield* denied;
      }

      const owner = yield* signedIn(request, "write");
      const receipt = yield* store.execute(owner, input);
      yield* forgetAppearance(owner, input.projectId);

      return receipt;
    }

    const { owner, access } = yield* authorize(request);

    if (input !== null) {
      if (access !== "edit") {
        return yield* denied;
      }

      return yield* store.execute(owner, input);
    }

    const projects = yield* store.list(owner);
    const fleet = yield* FleetFeed.use((feed) => feed.current);

    const current = yield* authorize(request);

    if (current.owner !== owner) {
      return yield* denied;
    }

    return snapshot(projects, fleet, current.projects);
  }),
);

export const ProjectRoutes = Layer.unwrap(
  Effect.gen(function* () {
    const projects = yield* ActiveProjects;

    if (projects === null) {
      return Layer.empty;
    }

    return Layer.mergeAll(grants, operations, history, directory).pipe(
      HttpRouter.provideRequest(Layer.succeed(ProjectStore, projects)),
    );
  }),
);
