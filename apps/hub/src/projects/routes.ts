import { createHash, randomBytes, randomUUID } from "node:crypto";

import { Cause, Effect, Layer, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";

import { HistoryChange, ManageHistory } from "@fleetfrog/protocol/dashboard/history";
import { HistoryRead } from "@fleetfrog/protocol/domain/history";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { ProjectCommand, ProjectError } from "@fleetfrog/protocol/projects";

import { DashboardSessions } from "../auth/dashboardSessions.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { approveSource, checkHistoryAccess, manageHistory } from "../history/manage.ts";
import { readHistory } from "../history/read.ts";
import { isCrossOrigin } from "../http/sameOrigin.ts";
import { ActiveProjects } from "./active.ts";
import { snapshot } from "./snapshot.ts";
import { ProjectStore } from "./store.ts";

const Access = Schema.Literals(["read", "edit"]);

const grantChange = Schema.Union([
  Schema.Struct({ access: Access }),
  Schema.Struct({ revoke: Schema.String.check(Schema.isUUID(), Schema.isLowercased()) }),
  Schema.Struct({ list: Schema.Literal(true) }),
]);

const decodeGrant = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ owner: UserId, access: Access })),
);

const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const denied = new ProjectError({ reason: "Denied" });
const invalid = new ProjectError({ reason: "Invalid" });

const signedIn = Effect.fn("Projects.session")(function* (
  request: HttpServerRequest.HttpServerRequest,
  intent?: "write",
) {
  const sessions = yield* DashboardSessions;

  const viewer = yield* sessions
    .viewer(request.headers, intent)
    .pipe(Effect.mapError(() => denied));

  const expected = request.headers["x-fleetfrog-owner"];

  if (viewer._tag !== "SignedIn" || (expected !== undefined && expected !== viewer.userId)) {
    return yield* denied;
  }

  return viewer.userId;
});

const authorize = Effect.fn("Projects.authorize")(function* (
  request: HttpServerRequest.HttpServerRequest,
  scope: "projects" | "history" = "projects",
) {
  const header = request.headers.authorization;

  if (header === undefined) {
    return { owner: yield* signedIn(request), access: "edit" as const };
  }

  if (!header.startsWith("Bearer ")) {
    return yield* denied;
  }

  const sql = yield* SqlClient.SqlClient;

  const permission =
    scope === "history" ? sql`and history_read for share of project_grants` : sql``;

  const [grant] =
    yield* sql`select owner,access from project_grants join users on users.id=project_grants.owner
       where token_hash=${hash(header.slice(7))} ${permission}`.pipe(
      Effect.flatMap(decodeGrant),
      Effect.orDie,
    );

  if (!grant) {
    return yield* denied;
  }

  return grant;
});

function post<A, R>(
  path: `/${string}`,
  operation: string,
  handler: (request: HttpServerRequest.HttpServerRequest) => Effect.Effect<A, ProjectError, R>,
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
      Effect.tapError((error) => Effect.annotateCurrentSpan("fleetfrog.outcome", error.reason)),
      Effect.withSpan(operation),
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
  Effect.fnUntraced(function* (request) {
    const change = yield* HttpServerRequest.schemaBodyJson(grantChange, {
      onExcessProperty: "error",
    }).pipe(Effect.mapError(() => invalid));

    const sql = yield* SqlClient.SqlClient;

    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const owner = yield* signedIn(request, "list" in change ? undefined : "write");

          if ("list" in change) {
            return yield* sql`select id,access,history_read as "historyRead" from project_grants where owner=${owner}`.pipe(
              Effect.orDie,
            );
          }

          if ("revoke" in change) {
            yield* sql`delete from project_grants where owner=${owner} and id=${change.revoke}`.pipe(
              Effect.orDie,
            );

            return { id: change.revoke };
          }

          const id = randomUUID();
          const token = randomBytes(32).toString("base64url");
          yield* sql`insert into project_grants (id,owner,token_hash,access) values (${id},${owner},${hash(token)},${change.access})`.pipe(
            Effect.orDie,
          );

          return { id, token };
        }),
      )
      .pipe(Effect.catchTag("SqlError", Effect.die));
  }),
);

const unavailable = new ProjectError({ reason: "Unavailable" });

const history = post(
  "/rpc/history",
  "History.request",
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
              const projects = snapshot(saved, yield* FleetFeed.use((feed) => feed.current));

              return { owner, operation: approveSource(owner, input, projects) };
            })
          : null;

      return yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const owner = Schema.is(HistoryChange)(input)
              ? yield* signedIn(request, "write")
              : (yield* authorize(request, "history")).owner;

            yield* checkHistoryAccess();

            if (input._tag === "Approve" || input._tag === "Move") {
              if (prepared?.owner !== owner) {
                return yield* denied;
              }

              return yield* prepared.operation;
            }

            if (read) {
              const result = yield* readHistory(owner, input);

              if (!result) {
                return yield* denied;
              }

              return result;
            }

            return yield* manageHistory(owner, input);
          }),
        )
        .pipe(Effect.catchTag(["SqlError", "SchemaError"], () => Effect.fail(unavailable)));
    },
    Effect.catchCauseIf(
      (cause) => !Cause.hasInterrupts(cause) && Cause.hasDies(cause),
      () => Effect.fail(unavailable),
    ),
    Effect.withTracerEnabled(false),
  ),
);

const operations = post(
  "/rpc/projects",
  "Projects.operation",
  Effect.fnUntraced(function* (request) {
    const input = yield* HttpServerRequest.schemaBodyJson(Schema.NullOr(ProjectCommand), {
      onExcessProperty: "error",
    }).pipe(Effect.mapError(() => invalid));

    const { owner, access } = yield* authorize(request);
    const store = yield* ProjectStore;

    if (input !== null) {
      if (access !== "edit") {
        return yield* denied;
      }

      return yield* store.execute(owner, input);
    }

    const projects = yield* store.list(owner);
    const fleet = yield* FleetFeed.use((feed) => feed.current);

    if ((yield* authorize(request)).owner !== owner) {
      return yield* denied;
    }

    return snapshot(projects, fleet);
  }),
);

export const ProjectRoutes = Layer.unwrap(
  Effect.gen(function* () {
    const projects = yield* ActiveProjects;

    if (projects === null) {
      return Layer.empty;
    }

    return Layer.mergeAll(grants, operations, history).pipe(
      HttpRouter.provideRequest(Layer.succeed(ProjectStore, projects)),
    );
  }),
);
