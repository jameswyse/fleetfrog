import { Array, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import {
  ActivityPosition,
  HistoryActivityReply,
  HistoryPosition,
} from "@fleetfrog/protocol/agent/history";
import { Count } from "@fleetfrog/protocol/domain/count";

import { lockCollectionOwner } from "../lockCollectionOwner.ts";
import { hubSessionId } from "../recordingId.ts";

import type { HistoryActivity } from "@fleetfrog/protocol/agent/history";
import type { SessionId } from "@fleetfrog/protocol/domain/history";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";
import type { SessionActivity } from "@fleetfrog/protocol/domain/sessionActivity";
import type { UserId } from "@fleetfrog/protocol/domain/user";

const { Position, Held, Denied, Unavailable } = HistoryActivityReply.cases;

const decodeProgress = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      transcript: HistoryPosition,
      events: Count,
      activity: ActivityPosition,
      replacing: Schema.Boolean,
    }),
  ),
);

function isAt(position: ActivityPosition, other: ActivityPosition) {
  return (
    position.reader === other.reader &&
    position.events === other.events &&
    position.rows === other.rows &&
    position.chain === other.chain
  );
}

function storedRow({ kind, key, ...facts }: SessionActivity) {
  const { at, until, event, turn, call, request, ...details } = {
    at: null,
    until: null,
    event: null,
    turn: null,
    call: null,
    request: null,
    ...facts,
  };

  return { kind, key, at, until, event, turn, call, request, details };
}

const stopCountingSummaries = Effect.fnUntraced(function* (
  owner: UserId,
  session: typeof SessionId.Type,
  summaries: readonly number[],
) {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`with corrected as (
      update history_events set prompt=false
      where owner=${owner} and session=${session} and ordinal=any(${summaries}::integer[]) and prompt
      returning 1
    )
    update history_sessions set prompts=prompts-(select count(*) from corrected),read_events=0
    where owner=${owner} and session=${session} and exists(select 1 from corrected)`;
});

export const detachActivity = Effect.fnUntraced(function* (
  owner: UserId,
  session: typeof SessionId.Type,
) {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`update history_activity set event=null,reader=0
    where owner=${owner} and session=${session} and reader>0`;
});

export const saveActivity = Effect.fnUntraced(function* (
  machine: MachineId,
  activity: HistoryActivity,
) {
  const sql = yield* SqlClient.SqlClient;
  const { tool, transcript, from, to, rows } = activity;
  const continues = from.reader === to.reader && to.rows - from.rows === rows.length;
  const session = hubSessionId(tool, activity);

  const owner = yield* lockCollectionOwner(machine, tool, {
    scope: "history",
    rows: sql`h.session=${session} and h.machine=${machine}`,
  });

  if (owner === null) {
    return Denied.make({});
  }

  const calls = rows.flatMap((row) => (row.kind === "tool" ? [row.key] : []));

  const summaries = rows.flatMap((row) =>
    row.kind === "compaction" && row.event !== undefined ? [row.event] : [],
  );

  const [stored] = yield* sql`select
      json_build_object('pieces',pieces,'chain',chain) as transcript,events,
      json_build_object('reader',activity_reader,'events',activity_events,'rows',activity_rows,
        'chain',activity_chain) as activity,
      exists(select 1 from history_replacements r where r.owner=h.owner and r.session=h.session)
        as replacing
    from history_sessions h
    where owner=${owner} and session=${session} and machine=${machine} and not purged
    for update`.pipe(Effect.flatMap(decodeProgress));

  if (stored?.replacing) {
    return Unavailable.make({});
  }

  if (
    !continues ||
    stored?.transcript.pieces !== transcript.pieces ||
    stored.transcript.chain !== transcript.chain
  ) {
    return Held.make({});
  }

  const startsAgain = from.rows === 0 && to.reader >= stored.activity.reader;

  if (isAt(stored.activity, to) || (!startsAgain && !isAt(stored.activity, from))) {
    return Position.make({ position: stored.activity });
  }

  if (startsAgain && to.reader === stored.activity.reader && stored.activity.rows > 0) {
    yield* sql`update history_activity set awaiting_reread=true
      where owner=${owner} and session=${session} and source='log'
        and reader=${to.reader} and not awaiting_reread`;
  }

  const latest = new Map(rows.map((row) => [`${row.kind} ${row.key}`, row]));

  yield* sql`insert into history_activity as a
      (owner,session,source,reader,kind,key,at,until,event,turn,call,request,details)
    select ${owner},${session},'log',${to.reader}::smallint,r.*
    from jsonb_to_recordset(${JSON.stringify(Array.fromIterable(latest.values()).map(storedRow))}::jsonb)
      as r(kind text,key text,at timestamptz,until timestamptz,event integer,turn text,call text,
        request text,details jsonb)
    on conflict(owner,session,source,kind,key) do update
    set awaiting_reread=false,reader=excluded.reader,at=excluded.at,until=excluded.until,event=excluded.event,
      turn=excluded.turn,call=excluded.call,request=excluded.request,details=excluded.details
    where a.awaiting_reread or (a.reader,a.at,a.until,a.event,a.turn,a.call,a.request,a.details) is distinct from
      (excluded.reader,excluded.at,excluded.until,excluded.event,excluded.turn,excluded.call,
        excluded.request,excluded.details)`;

  if (Array.isArrayNonEmpty(summaries)) {
    yield* stopCountingSummaries(owner, session, summaries);
  }

  const recordsSettings = rows.some((row) => row.kind === "settings");

  const complete = to.events === stored.events;

  yield* sql`with removed as (
      delete from history_activity where owner=${owner} and session=${session}
        and ${complete} and source='log' and (awaiting_reread or reader<${to.reader})
      returning kind,key
    )
    update history_sessions set activity_reader=${to.reader},activity_events=${to.events},
      previous_activity_events=case when ${complete} then 0
        when ${startsAgain} then greatest(previous_activity_events,activity_events)
        else previous_activity_events end,
      activity_rows=${to.rows},activity_chain=${to.chain},
      read_events=case when exists(
        select 1 from history_thread_evidence where owner=${owner} and session=${session}
          and sent_at is not null and (${startsAgain} or call=any(${calls}::text[])
            or call in (select key from removed where kind='tool'))
      ) then 0 else read_events end,
      counted_chain=case when ${recordsSettings} or exists(select 1 from removed where kind='settings')
        then null else counted_chain end
    where owner=${owner} and session=${session}`;

  return Position.make({ position: to });
});
