import { Effect, Predicate, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { SessionPage } from "@fleetfrog/protocol/domain/history";

import type { ProjectSelection } from "@fleetfrog/protocol/dashboard/clientGrants";
import type { SessionId } from "@fleetfrog/protocol/domain/history";
import type { UserId } from "@fleetfrog/protocol/domain/user";

const denied = new Denied();

const decodeSessions = Schema.decodeUnknownEffect(Schema.Array(SessionPage.fields.session));

export interface HistoryReader {
  readonly owner: UserId;
  readonly projects: ProjectSelection;
}

export function readableBy(
  sql: SqlClient.SqlClient,
  { owner, projects }: HistoryReader,
  session: string,
) {
  return sql`${sql(session)}.owner=${owner}
    ${projects === "all" ? sql`` : sql`and ${sql(session)}.required_projects <@ ${projects}::text[]`}`;
}

export const visibleHistory = Effect.fnUntraced(function* (
  reader: HistoryReader,
  selected?: ReadonlyArray<string | null>,
) {
  const sql = yield* SqlClient.SqlClient;
  const { projects } = reader;
  const readable = readableBy(sql, reader, "s");

  if (!selected) {
    return readable;
  }

  const named = selected.filter(Predicate.isNotNull);
  const unassigned = named.length < selected.length;

  if (projects !== "all" && (unassigned || named.some((project) => !projects.includes(project)))) {
    return yield* denied;
  }

  return sql`${readable} and (s.project=any(${named}::text[])
    ${unassigned ? sql`or s.project is null` : sql``})`;
});

export const openSession = Effect.fnUntraced(function* (
  reader: HistoryReader,
  session: typeof SessionId.Type,
) {
  const sql = yield* SqlClient.SqlClient;
  const visible = yield* visibleHistory(reader);

  const [header] =
    yield* sql`select project,matched_project as "matchedProject",tool,native_session as "nativeSession",
     coalesce(required_projects,'{}') as "requiredProjects",machine,events,events<target as incomplete
   from retained_history_sessions s where ${visible} and s.session=${session} for share`.pipe(
      Effect.flatMap(decodeSessions),
    );

  return header ?? (yield* denied);
});
