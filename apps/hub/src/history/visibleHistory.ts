import { Effect, Predicate } from "effect";
import { SqlClient } from "effect/sql";

import { Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";

import type { ProjectSelection } from "@fleetfrog/protocol/dashboard/clientGrants";
import type { UserId } from "@fleetfrog/protocol/domain/user";

const denied = new Denied();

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

export function isMainSession(sql: SqlClient.SqlClient, reader: HistoryReader) {
  return sql`not exists(select 1 from retained_history_sessions p
    where p.session=s.parent and ${readableBy(sql, reader, "p")})`;
}

export const visibleHistory = Effect.fnUntraced(function* (
  reader: HistoryReader,
  selected?: ReadonlyArray<string | null>,
  session: string = "s",
) {
  const sql = yield* SqlClient.SqlClient;
  const { projects } = reader;
  const readable = readableBy(sql, reader, session);

  if (!selected) {
    return readable;
  }

  const named = selected.filter(Predicate.isNotNull);
  const unassigned = named.length < selected.length;

  if (projects !== "all" && (unassigned || named.some((project) => !projects.includes(project)))) {
    return yield* denied;
  }

  return sql`${readable} and (${sql(session)}.project=any(${named}::text[])
    ${unassigned ? sql`or ${sql(session)}.project is null` : sql``})`;
});
