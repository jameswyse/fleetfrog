import { createHash, randomBytes, randomUUID } from "node:crypto";

import { InMemory } from "@alchemy.run/domain/InMemory";
import { Cause, DateTime, Effect, Layer, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";

import { ManageHistory } from "@fleetfrog/protocol/dashboard/history";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { HistoryRead } from "@fleetfrog/protocol/domain/history";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { ProjectCommand, ProjectError } from "@fleetfrog/protocol/projects";

import { DashboardSessions } from "../auth/dashboardSessions.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { approveSource, checkHistoryAccess, manageHistory } from "../history/manage.ts";
import { readHistory } from "../history/read.ts";
import { isCrossOrigin } from "../http/sameOrigin.ts";
import { HubConfig } from "../hubConfig.ts";
import { Handlers, Projects } from "./model.ts";
import { domainStore, ProjectStore } from "./store.ts";

import type { Fleet } from "@fleetfrog/protocol/domain/fleet";
import type { ProjectSnapshot } from "@fleetfrog/protocol/projects";

import type { SavedProject } from "./model.ts";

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
) {
  const sessions = yield* DashboardSessions;
  const viewer = yield* sessions.viewer(request.headers).pipe(Effect.mapError(() => denied));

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

function snapshot(saved: readonly SavedProject[], fleet: Fleet): ProjectSnapshot {
  const machines = new Map(fleet.machines.map((machine) => [machine.id, machine]));

  const checkouts = new Map<string, Fleet["repositories"][number]["checkouts"]>(
    fleet.repositories.map((repo) => [repo.key, repo.checkouts]),
  );

  for (const repo of fleet.archive) {
    checkouts.set(repo.key, [...(checkouts.get(repo.key) ?? []), ...repo.checkouts]);
  }

  return {
    repositories: fleet.repositories.map(({ key, label }) => ({ key, label })),
    projects: saved.map(({ projectId, name, revision, links }) => ({
      projectId,
      name,
      revision,
      links: links.map((link) => ({
        ...link,
        copies: (checkouts.get(link.key) ?? []).flatMap(({ machineId, checkout }) => {
          const machine = machines.get(machineId);

          if (!machine) {
            return [];
          }

          const head = checkout.status._tag === "Read" ? checkout.status.git.head : null;

          return [
            {
              machineId,
              machine: machineLabel(machine),
              path: checkout.path,
              worktree: checkout.worktree._tag === "Linked" ? checkout.worktree.mainPath : null,
              branch: head && head._tag !== "Detached" ? head.name : null,
              archived: checkout.placement._tag === "Archive",
              online: machine.connection._tag === "Online",
              observedAt: DateTime.formatIso(checkout.scannedAt),
            },
          ];
        }),
      })),
    })),
  };
}

function post<A, R>(
  path: `/${string}`,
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
  Effect.fn("Projects.grant")(function* (request) {
    const change = yield* HttpServerRequest.schemaBodyJson(grantChange, {
      onExcessProperty: "error",
    }).pipe(Effect.mapError(() => invalid));

    const sql = yield* SqlClient.SqlClient;

    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const owner = yield* signedIn(request);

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
  Effect.fnUntraced(
    function* (request) {
      const input = yield* HttpServerRequest.schemaBodyJson(
        Schema.Union([HistoryRead, ManageHistory]),
        {
          onExcessProperty: "error",
        },
      ).pipe(Effect.mapError(() => invalid));

      if (request.headers.authorization !== undefined && Schema.is(ManageHistory)(input)) {
        return yield* denied;
      }

      const sql = yield* SqlClient.SqlClient;

      const approval =
        input._tag === "Approve"
          ? yield* Effect.gen(function* () {
              const owner = yield* signedIn(request);
              const saved = yield* ProjectStore.use((store) => store.list(owner));

              return {
                owner,
                projects: snapshot(saved, yield* FleetFeed.use((feed) => feed.current)),
              };
            })
          : null;

      return yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const { owner } = yield* authorize(request, "history");
            yield* checkHistoryAccess();

            if (input._tag === "Approve") {
              if (approval?.owner !== owner) {
                return yield* denied;
              }

              return yield* approveSource(owner, input, approval.projects);
            }

            if (input._tag === "Search" || input._tag === "Session" || input._tag === "Usage") {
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
  Effect.fn("Projects.operation")(function* (request) {
    const input = yield* HttpServerRequest.schemaBodyJson(Schema.NullOr(ProjectCommand)).pipe(
      Effect.mapError(() => invalid),
    );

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
    const { projects } = yield* HubConfig;

    if (projects === null) {
      return Layer.empty;
    }

    const platform =
      projects === "memory"
        ? Projects.layer(Handlers).pipe(Layer.provide(InMemory))
        : (yield* Effect.promise(() => import("./cluster.ts"))).clusterLayer;

    const store = domainStore.pipe(Layer.provide(platform));

    return Layer.mergeAll(grants, operations, history).pipe(HttpRouter.provideRequest(store));
  }),
);
