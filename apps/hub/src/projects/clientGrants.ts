import { createHash, randomBytes, randomUUID } from "node:crypto";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { ClientGrant, ProjectSelection } from "@fleetfrog/protocol/dashboard/clientGrants";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { ProjectError } from "@fleetfrog/protocol/projects";

import { DashboardSessions } from "../auth/dashboardSessions.ts";
import { checkHistoryAccess } from "../history/manage.ts";
import { HubConfig } from "../hubConfig.ts";
import { ProjectStore } from "./store.ts";

import type { HttpServerRequest } from "effect/http";

import type { GrantRequest } from "@fleetfrog/protocol/dashboard/clientGrants";

const conflict = new ProjectError({ reason: "Conflict" });

const decodeGrant = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({ owner: UserId, access: ClientGrant.fields.access, projects: ProjectSelection }),
  ),
);

const decodeClients = Schema.decodeUnknownEffect(Schema.Array(ClientGrant));

const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const denied = new ProjectError({ reason: "Denied" });
const invalid = new ProjectError({ reason: "Invalid" });

export const signedIn = Effect.fn("Projects.session")(function* (
  request: HttpServerRequest.HttpServerRequest,
  intent?: "write",
) {
  const sessions = yield* DashboardSessions;
  const expected = request.headers["x-fleetfrog-owner"];

  const owner = sessions.viewer(request.headers, intent).pipe(
    Effect.mapError(() => denied),
    Effect.flatMap((viewer) =>
      viewer._tag === "SignedIn" && (expected === undefined || expected === viewer.userId)
        ? Effect.succeed(viewer.userId)
        : Effect.fail(denied),
    ),
  );

  if (intent !== "write") {
    return yield* owner;
  }

  const sql = yield* SqlClient.SqlClient;
  const { projects } = yield* HubConfig;

  return yield* sql
    .withTransaction(
      Effect.gen(function* () {
        yield* sql`lock table settings in share mode`;
        const userId = yield* owner;
        yield* sql`insert into project_installation (id,storage) values (1,${projects}) on conflict do nothing`;

        return userId;
      }),
    )
    .pipe(Effect.catchTag("SqlError", Effect.die));
});

export const authorize = Effect.fn("Projects.authorize")(function* (
  request: HttpServerRequest.HttpServerRequest,
  operation: "readProjects" | "readHistory" | "editProjects" = "readProjects",
) {
  const header = request.headers.authorization;

  if (header === undefined) {
    return {
      owner: yield* signedIn(request, operation === "editProjects" ? "write" : undefined),
      access: "edit" as const,
      projects: "all" as const,
    };
  }

  if (!header.startsWith("Bearer ")) {
    return yield* denied;
  }

  const sql = yield* SqlClient.SqlClient;

  const permission =
    operation === "readHistory" ? sql`and history_read for share of project_grants` : sql``;

  const [grant] = yield* sql`select owner,access,
      coalesce(to_json(project_ids),'"all"'::json) as projects from project_grants join users on users.id=project_grants.owner
       where token_hash=${hash(header.slice(7))} ${permission}`.pipe(
    Effect.flatMap(decodeGrant),
    Effect.orDie,
  );

  if (!grant) {
    return yield* denied;
  }

  return grant;
});

export const listGrants = Effect.fnUntraced(function* (owner: UserId, id?: string) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`select id,label,access,revision,history_read as "historyRead",
      coalesce(to_json(project_ids),'"all"'::json) as projects
    from project_grants where owner=${owner} ${id ? sql`and id=${id}` : sql``} order by id`.pipe(
    Effect.flatMap(decodeClients),
  );
});

type SelectionChange = Extract<GrantRequest, { projects: ProjectSelection }>;

const validateSelection = Effect.fnUntraced(function* (owner: UserId, change: SelectionChange) {
  let existing: ReadonlySet<string> | undefined;

  if (change._tag === "Update") {
    const [grant] = yield* listGrants(owner, change.id);

    if (!grant || grant.revision !== change.revision) {
      return yield* conflict;
    }

    if (grant.access === "edit" && change.projects !== "all") {
      return yield* invalid;
    }

    if (grant.projects !== "all") {
      existing = new Set(grant.projects);
    }
  }

  if (change.projects === "all") {
    return yield* Effect.void;
  }

  const store = yield* ProjectStore;

  return yield* Effect.forEach(
    change.projects.filter((id) => !existing?.has(id)),
    (id) => store.exists(owner, id).pipe(Effect.filterOrFail(Boolean, () => denied)),
    { concurrency: 4, discard: true },
  );
});

export const manageGrants = Effect.fnUntraced(
  function* (request: HttpServerRequest.HttpServerRequest, change: GrantRequest) {
    if (request.headers.authorization !== undefined) {
      return yield* denied;
    }

    const sql = yield* SqlClient.SqlClient;

    if ("list" in change || ("_tag" in change && change._tag === "List")) {
      const clients = yield* listGrants(yield* signedIn(request));

      if ("list" in change) {
        if (clients.some((client) => client.label !== null)) {
          return yield* conflict;
        }

        return clients.map(({ id, access, historyRead }) => ({ id, access, historyRead }));
      }

      return clients;
    }

    const owner = yield* signedIn(request);

    if ("projects" in change) {
      yield* validateSelection(owner, change);
    }

    return yield* sql.withTransaction(
      Effect.gen(function* () {
        if ((yield* signedIn(request, "write")) !== owner) {
          return yield* denied;
        }

        if ("revoke" in change || ("_tag" in change && change._tag === "Revoke")) {
          const id = "revoke" in change ? change.revoke : change.id;

          const [removed] = yield* sql`delete from project_grants where owner=${owner} and id=${id}
            ${"revision" in change ? sql`and revision=${change.revision}` : sql``} returning id`;

          if (!removed && "revision" in change) {
            return yield* conflict;
          }

          return { id };
        }

        const selected =
          "projects" in change && change.projects !== "all" ? change.projects.toSorted() : null;

        if ("_tag" in change && change._tag === "Update") {
          if (change.historyRead) {
            yield* checkHistoryAccess();
          }

          const [updated] = yield* sql`update project_grants
        set label=${change.label},project_ids=${selected}::text[],history_read=${change.historyRead},revision=revision+1
        where owner=${owner} and id=${change.id} and revision=${change.revision}
        returning id`;

          if (!updated) {
            return yield* conflict;
          }

          return { id: change.id };
        }

        const id = "id" in change ? change.id : randomUUID();
        const token = randomBytes(32).toString("base64url");
        const access = "access" in change ? change.access : "read";
        const label = "label" in change ? change.label : null;

        const [created] =
          yield* sql`insert into project_grants (id,owner,token_hash,access,label,project_ids)
          values (${id},${owner},${hash(token)},${access},${label},${selected}::text[])
          on conflict (owner, id) do nothing returning id`;

        if (!created) {
          return yield* conflict;
        }

        return { id, token };
      }),
    );
  },
  Effect.catchTag(["SqlError", "SchemaError"], () =>
    Effect.fail(new ProjectError({ reason: "Unavailable" })),
  ),
  Effect.withTracerEnabled(false),
);
