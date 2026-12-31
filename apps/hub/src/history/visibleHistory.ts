import { Effect, Predicate } from "effect";
import { SqlClient } from "effect/sql";

import { type CurrentCaller, Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";

import type { ProjectSelection } from "@fleetfrog/protocol/dashboard/clientGrants";
import type { UsageFilters } from "@fleetfrog/protocol/domain/usage";
import type { UserId } from "@fleetfrog/protocol/domain/user";

const denied = new Denied();

export interface HistoryReader {
  readonly owner: UserId;
  readonly projects: ProjectSelection;
  readonly repeatableRead?: true;
}

export function setHistoryOwner(sql: SqlClient.SqlClient, { owner, projects }: HistoryReader) {
  return sql`select set_config('fleetfrog.history_owner',${projects === "all" ? owner : ""},true)`;
}

export const historyReader = Effect.fnUntraced(function* (caller: CurrentCaller["Service"]) {
  const sql = yield* SqlClient.SqlClient;
  const projects = yield* caller.history;
  const owner = caller.owner;

  yield* setHistoryOwner(sql, { owner, projects });

  return { owner, projects };
});

export function readableBy(
  sql: SqlClient.SqlClient,
  { owner, projects }: HistoryReader,
  session: string,
) {
  return sql`${sql(session)}.owner=${owner}
    ${projects === "all" ? sql`` : sql`and ${sql(session)}.required_projects <@ ${projects}::text[]`}`;
}

export function canSeePlace(sql: SqlClient.SqlClient, reader: HistoryReader, session: string) {
  return reader.projects === "all"
    ? sql`true`
    : sql`not exists(
        select 1 from unnest(${sql(session)}.place_evidence) evidence(session) where not exists(
          select 1 from retained_history_sessions seen
          where seen.session=evidence.session and ${readableBy(sql, reader, "seen")}
        )
      )`;
}

export function chosenSessions(
  sql: SqlClient.SqlClient,
  {
    project,
    repository,
    machine,
    agent,
  }: Pick<UsageFilters, "project" | "repository" | "machine" | "agent">,
) {
  return [
    project !== undefined && sql`s.project is not distinct from ${project}::text`,
    repository !== undefined && sql`s.repository is not distinct from ${repository}::text`,
    machine !== undefined && sql`s.machine=${machine}`,
    agent !== undefined && sql`s.tool=${agent}`,
  ].filter((condition) => condition !== false);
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
