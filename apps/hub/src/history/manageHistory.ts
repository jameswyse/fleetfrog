import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { Conflict, Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { MachineSessions, PurgeReceipt } from "@fleetfrog/protocol/dashboard/history";
import { Count } from "@fleetfrog/protocol/domain/count";

import { JsonColumn } from "../persistence/database.ts";
import { lockHistory } from "./lockHistory.ts";

import type { ManageHistory } from "@fleetfrog/protocol/dashboard/history";
import type { UserId } from "@fleetfrog/protocol/domain/user";

const denied = new Denied();

export const checkHistoryAccess = Effect.fnUntraced(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [enabled] = yield* sql`select 1 from history_access where not quarantined for share`;

  return yield* enabled ? Effect.void : Effect.fail(denied);
});

export const permitHistory = Effect.fnUntraced(function* (
  owner: UserId,
  input: Extract<ManageHistory, { _tag: "Permit" }>,
) {
  const sql = yield* SqlClient.SqlClient;

  const [updated] =
    yield* sql`update project_grants set history_read=${input.read}, revision=revision+1
      where id=${input.grant} and owner=${owner} and (label is null or not ${input.read}) returning id`;

  if (!updated) {
    return yield* denied;
  }

  return { grant: input.grant, read: input.read };
});

export const moveSession = Effect.fnUntraced(function* (
  owner: UserId,
  input: Extract<ManageHistory, { _tag: "Move" }>,
) {
  const sql = yield* SqlClient.SqlClient;
  const { session, from, project } = input;

  const [moved] =
    yield* sql`update history_sessions set assigned_project=nullif(${project},project),
        previous_projects=array_remove(array_remove(array_append(previous_projects,assigned_project),null),${project})
        where owner=${owner} and session=${session} and not purged
        and (coalesce(assigned_project,project) is not distinct from ${from}
          or coalesce(assigned_project,project)=${project}) returning session`;

  if (!moved) {
    return yield* new Conflict();
  }

  yield* sql`with recursive subagents as (
      select session from history_sessions where owner=${owner} and parent=${session}
      union
      select h.session from history_sessions h join subagents s on h.parent=s.session
      where h.owner=${owner}
    )
    update history_sessions set assigned_project=nullif(${project},project),
      previous_projects=array_remove(array_remove(array_append(previous_projects,assigned_project),null),${project})
    where owner=${owner} and session in (select session from subagents) and not purged`;

  return { session, project };
});

export const purgeSession = Effect.fnUntraced(function* (
  owner: UserId,
  input: Extract<ManageHistory, { _tag: "Purge" }>,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* lockHistory(owner);
  yield* sql`select purge_codex_session(${owner},${input.session})`;

  return { owner, session: input.session };
});

export const purgeCount = Effect.fnUntraced(function* (owner: UserId) {
  const sql = yield* SqlClient.SqlClient;

  const [row] = yield* sql`select count(*)::int as count from history_sessions
        where owner=${owner} and purged`;

  return yield* Schema.decodeUnknownEffect(Count)(row?.count);
});

const decodeCounts = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({ ...MachineSessions.fields, counts: JsonColumn(MachineSessions.fields.counts) }),
  ),
);

export const sessionCounts = Effect.fnUntraced(function* (owner: UserId) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`select id as machine,session_counts_json as counts from machines
    where owner=${owner} and session_counts_json is not null order by id`.pipe(
    Effect.flatMap(decodeCounts),
  );
});

export const listReceipts = Effect.fnUntraced(function* (owner: UserId) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`select owner,session from history_sessions where owner=${owner} and purged order by session`.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(PurgeReceipt))),
  );
});
