import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { SavedProject } from "@fleetfrog/domain/Project/SavedProject";
import { ProjectsUnavailable } from "@fleetfrog/protocol/dashboard/clientRpcs";

import { JsonColumn } from "../persistence/database.ts";

import type { UserId } from "@fleetfrog/protocol/domain/user";

const Saved = JsonColumn(SavedProject);

const decodeSaved = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({ project_id: Schema.String, saved: Saved }).check(
      Schema.makeFilter((row) => row.saved.projectId === row.project_id),
    ),
  ),
);

export const listProjects = Effect.fn("Projects.list")(function* (
  owner: UserId,
  projectId?: string,
) {
  const sql = yield* SqlClient.SqlClient;

  const rows =
    yield* sql`select project_id,saved from projects where owner=${owner} and saved is not null
      ${projectId === undefined ? sql`` : sql`and project_id=${projectId}`} order by project_id`.pipe(
      Effect.flatMap(decodeSaved),
    );

  return rows.map(({ saved }) => saved);
});

const checkPending = Effect.fnUntraced(function* (
  blocked: { readonly project_id: string } | undefined,
) {
  if (blocked) {
    yield* Effect.logWarning("A pending project edit blocked access.").pipe(
      Effect.annotateLogs({ projectId: blocked.project_id }),
    );

    return yield* new ProjectsUnavailable();
  }

  return undefined;
});

export const selectedProjectsExist = Effect.fn("Projects.selection")(function* (
  owner: UserId,
  ids: readonly string[],
) {
  const sql = yield* SqlClient.SqlClient;

  const rows = yield* sql`select project_id,pending is not null as blocked from projects
    where owner=${owner} and ${sql.in("project_id", ids)} for share`.pipe(
    Effect.flatMap(
      Schema.decodeUnknownEffect(
        Schema.Array(Schema.Struct({ project_id: Schema.String, blocked: Schema.Boolean })),
      ),
    ),
  );

  yield* checkPending(rows.find((row) => row.blocked));

  return rows.length === ids.length;
});
