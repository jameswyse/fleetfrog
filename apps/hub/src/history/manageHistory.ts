import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { Conflict, Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { MachineCollection, PurgeReceipt } from "@fleetfrog/protocol/dashboard/history";
import { Count } from "@fleetfrog/protocol/domain/count";

import { AuditLog, nameOf } from "../activity/auditLog.ts";
import { JsonColumn } from "../persistence/database.ts";
import { findMainSession, shareProjectWithSubagents } from "./conversationProject.ts";
import { recordingsOfConversation } from "./copies/conversationCopies.ts";
import { lockHistory } from "./lockHistory.ts";

import type { HistoryChange } from "@fleetfrog/protocol/dashboard/history";
import type { UserId } from "@fleetfrog/protocol/domain/user";

const denied = new Denied();

export const checkHistoryAccess = Effect.fnUntraced(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [enabled] = yield* sql`select 1 from history_access where not quarantined for share`;

  return yield* enabled ? Effect.void : Effect.fail(denied);
});

const decodePermitted = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ label: Schema.NullOr(Schema.String), changed: Schema.Boolean })),
);

export const permitHistory = Effect.fnUntraced(function* (
  owner: UserId,
  input: HistoryChange["Permit"],
) {
  const sql = yield* SqlClient.SqlClient;
  const audit = yield* AuditLog;

  const [updated] = yield* sql`with before as (
      select id,history_read from project_grants where id=${input.grant} and owner=${owner} for update
    )
    update project_grants g set history_read=${input.read}, revision=revision+1
      from before where g.id=before.id and g.owner=${owner} and (label is null or not ${input.read})
      returning g.label,before.history_read<>${input.read} as changed`.pipe(
    Effect.flatMap(decodePermitted),
  );

  if (!updated) {
    return yield* denied;
  }

  if (updated.changed) {
    yield* audit.recordForOwner({
      owner,
      by: { grant: null },
      event: { _tag: "ClientChanged" },
      detail: {
        ...nameOf(updated.label),
        sessionAccess: input.read,
      },
    });
  }

  return { grant: input.grant, read: input.read };
});

export const moveSession = Effect.fnUntraced(function* (
  owner: UserId,
  input: HistoryChange["Move"],
) {
  const sql = yield* SqlClient.SqlClient;
  const { session, from, project } = input;
  const main = yield* findMainSession(owner, session);

  const [current] = yield* sql`select 1 from history_sessions
    where owner=${owner} and session=${main} and not purged
      and (coalesce(assigned_project,project) is not distinct from ${from}
        or coalesce(assigned_project,project)=${project}) for update`;

  if (!current) {
    return yield* new Conflict();
  }

  const recordings = yield* recordingsOfConversation({ owner, projects: "all" }, main);

  yield* sql`update history_sessions set
          assigned_project=case when coalesce(assigned_project,project)=${project}
            then assigned_project else nullif(${project},project) end,
        previous_projects=array_remove(array_remove(array_append(previous_projects,assigned_project),null),${project})
        where owner=${owner} and session=any(${recordings}::uuid[]) and not purged`;

  yield* shareProjectWithSubagents(owner, recordings);

  return { session, project };
});

export const purgeSession = Effect.fnUntraced(function* (
  owner: UserId,
  input: HistoryChange["Purge"],
) {
  const sql = yield* SqlClient.SqlClient;
  const audit = yield* AuditLog;
  yield* lockHistory(owner);

  const collected = yield* sql`select 1 from history_sessions
    where owner=${owner} and session=${input.session} and not purged`;

  const recordings = yield* recordingsOfConversation({ owner, projects: "all" }, input.session);

  if (collected.length > 0 && recordings.length - 1 !== input.otherCopies) {
    return yield* new Conflict();
  }

  const doomed = collected.length > 0 ? recordings : [input.session];

  yield* sql`select purge_codex_session(${owner},session)
    from unnest(${doomed}::uuid[]) as doomed(session)`;

  if (collected.length > 0) {
    yield* audit.recordForOwner({
      owner,
      by: { grant: null },
      event: { _tag: "SessionDeleted" },
      detail: {},
    });
  }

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
    Schema.Struct({
      ...MachineCollection.fields,
      counts: JsonColumn(MachineCollection.fields.counts),
    }),
  ),
);

export const collectionCounts = Effect.fnUntraced(function* (owner: UserId) {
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
