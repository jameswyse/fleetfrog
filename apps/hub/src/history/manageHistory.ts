import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { Conflict } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { MachineCollection } from "@fleetfrog/protocol/dashboard/history";
import { Count } from "@fleetfrog/protocol/domain/count";
import { SessionId } from "@fleetfrog/protocol/domain/history";

import { AuditLog, nameOf } from "../activity/auditLog.ts";
import { JsonColumn } from "../persistence/database.ts";
import { findMainSession, shareProjectWithSubagents } from "./conversationProject.ts";
import { compareMovedForks, recordingsOfConversation } from "./copies/conversationCopies.ts";
import { lockHistory } from "./lockHistory.ts";
import { placeScratchSessions } from "./matchSessions.ts";
import { updateThreads } from "./threadEvidence.ts";

import type { Statement } from "effect/sql";

import type { HistoryChange } from "@fleetfrog/protocol/dashboard/history";
import type { UserId } from "@fleetfrog/protocol/domain/user";

const decodeMoves = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      moved: Schema.Boolean,
      from: Schema.NullOr(Schema.String),
      to: Schema.NullOr(Schema.String),
    }),
  ),
);

const decodeSessions = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ session: SessionId })),
);

export const moveSession = Effect.fnUntraced(function* (
  owner: UserId,
  input: HistoryChange["Move"],
) {
  const sql = yield* SqlClient.SqlClient;
  const audit = yield* AuditLog;
  const { session, from, project } = input;
  const main = yield* findMainSession(owner, session);
  const recordings = yield* recordingsOfConversation({ owner, projects: "all" }, main);

  const nameOfProject = (id: Statement.Fragment) =>
    sql`(select saved::json->>'name' from projects p where p.owner=s.owner and p.project_id=${id})`;

  const [current] = yield* sql`select
      exists(select 1 from history_sessions r
        where r.owner=s.owner and r.session=any(${recordings}::uuid[]) and not r.purged
          and coalesce(r.assigned_project,r.project) is distinct from ${project}) as moved,
      ${nameOfProject(sql`nullif(coalesce(s.assigned_project,s.project),${project})`)} as from,
      ${nameOfProject(sql`${project}`)} as to
    from history_sessions s
    where owner=${owner} and session=${main} and not purged
      and (coalesce(assigned_project,project) is not distinct from ${from}
        or coalesce(assigned_project,project)=${project}) for update`.pipe(
    Effect.flatMap(decodeMoves),
  );

  if (!current) {
    return yield* new Conflict();
  }

  yield* sql`update history_sessions set
          assigned_project=case when coalesce(assigned_project,project)=${project}
            then assigned_project else nullif(${project},project) end,
        previous_projects=array_remove(array_remove(array_append(previous_projects,assigned_project),null),${project})
        where owner=${owner} and session=any(${recordings}::uuid[]) and not purged`;

  yield* shareProjectWithSubagents(owner, recordings);
  yield* placeScratchSessions(owner);

  if (current.moved) {
    yield* compareMovedForks(owner, recordings);

    yield* audit.recordForOwner({
      owner,
      by: { grant: null },
      event: { _tag: "SessionMoved" },
      detail: {
        ...nameOf(current.to),
        ...(current.from !== null && { previousName: current.from }),
      },
    });
  }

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

  const purged = yield* sql`select distinct session from history_thread_evidence
    join history_sessions using(owner,session)
    where owner=${owner} and purged`.pipe(Effect.flatMap(decodeSessions));

  yield* updateThreads(owner, {
    changed: [],
    reread: purged.map(({ session }) => session),
    evidence: [],
  });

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
