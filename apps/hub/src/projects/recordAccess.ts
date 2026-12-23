import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { SavedProject } from "@fleetfrog/domain/Project/SavedProject";
import {
  CurrentCaller,
  Denied,
  ProjectsUnavailable,
} from "@fleetfrog/protocol/dashboard/clientRpcs";

import { AuditLog, requesterOf } from "../activity/auditLog.ts";
import { JsonColumn } from "../persistence/database.ts";
import { rpcStorage } from "../persistence/storageFailure.ts";
import { ProjectStore } from "./projectStore.ts";

import type { ProjectChange } from "@fleetfrog/protocol/domain/hubEvent";

export const projectAccess = Effect.fnUntraced(function* (
  projectId: string,
  intent: "read" | "write",
) {
  const caller = yield* CurrentCaller;
  const { owner } = caller;
  const sql = yield* SqlClient.SqlClient;
  const store = yield* ProjectStore;

  if (intent === "write") {
    if (caller._tag === "Owner") {
      yield* caller.write;
    } else if (caller.access !== "edit") {
      return yield* new Denied();
    }
  }

  const projects = yield* caller.projects;

  if (projects !== "all" && !projects.includes(projectId)) {
    return yield* new Denied();
  }

  const [row] = yield* sql`select pending is not null as blocked from projects
    where owner=${owner} and project_id=${projectId} and saved is not null
    ${intent === "write" ? sql`for update` : sql`for share`}`;

  if (!row) {
    return yield* new Denied();
  }

  if ((intent === "write" && row.blocked) || store.removing.has(owner)) {
    return yield* new ProjectsUnavailable();
  }

  return caller;
});

const decodeNames = Schema.decodeUnknownEffect(
  Schema.Tuple([
    Schema.Struct({ saved: JsonColumn(Schema.Struct({ name: SavedProject.fields.name })) }),
  ]),
);

export const recordChange = Effect.fnUntraced(function* (
  caller: CurrentCaller["Service"],
  projectId: string,
  change: ProjectChange,
) {
  const { owner } = caller;
  const sql = yield* SqlClient.SqlClient;
  const audit = yield* AuditLog;

  const [{ saved }] = yield* sql`select saved from projects
    where owner=${owner} and project_id=${projectId}`.pipe(Effect.flatMap(decodeNames));

  yield* audit.recordForOwner({
    owner,
    by: requesterOf(caller),
    event: { _tag: "ProjectChanged" },
    detail: { name: saved.name, change },
  });
});

export function transaction<A, E, R>(effect: Effect.Effect<A, E, R>) {
  return SqlClient.SqlClient.use((sql) => sql.withTransaction(effect)).pipe(
    Effect.withTracerEnabled(false),
    rpcStorage,
  );
}

export function write<A, E, R>(effect: Effect.Effect<A, E, R>) {
  return ProjectStore.use((store) => store.available).pipe(Effect.andThen(transaction(effect)));
}
