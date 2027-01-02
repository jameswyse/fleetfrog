import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { Count } from "@fleetfrog/protocol/domain/count";
import { currentOrdinal } from "@fleetfrog/protocol/domain/eventMoves";

import { detachActivity } from "../activity/saveActivity.ts";
import { joinConversation } from "../conversationProject.ts";
import { comparedKind, separateCodexCopies } from "../copies/conversationCopies.ts";
import { lockHistory } from "../lockHistory.ts";
import { matchSession } from "../matchSessions.ts";
import { findMoves } from "./findMoves.ts";

import type { SessionId } from "@fleetfrog/protocol/domain/history";
import type { UserId } from "@fleetfrog/protocol/domain/user";

import type { EventShift } from "./findMoves.ts";

const decodeLengths = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ before: Count, after: Count })),
);

const decodeIdentities = Schema.decodeUnknownEffect(
  Schema.Tuple([
    Schema.Struct({
      events: Schema.Array(
        Schema.Struct({ place: Schema.String, text: Schema.String, isCall: Schema.Boolean }),
      ),
    }),
  ]),
);

const decodeSaved = Schema.decodeUnknownEffect(Schema.Tuple([Schema.Struct({ bytes: Count })]));

type Identities = Effect.Success<ReturnType<typeof decodeIdentities>>[0]["events"];

const readIdentities = Effect.fnUntraced(function* (
  events: "history_events" | "history_replacement_events",
  owner: UserId,
  session: typeof SessionId.Type,
  length: number,
) {
  const sql = yield* SqlClient.SqlClient;

  const [{ events: identities }] = yield* sql`select coalesce(json_agg(json_build_object(
        'place',concat_ws(' ',${comparedKind(sql, "e")},at,call,name),
        'text',concat_ws(' ',at,call,md5(body)),'isCall',kind='call'
      ) order by ordinal),'[]') as events
    from (
      select ordinal,kind,body,details::json->>'at' as at,details::json->>'call' as call,
        details::json->>'name' as name
      from ${sql(events)} where owner=${owner} and session=${session} and ordinal<${length}
    ) e`.pipe(Effect.flatMap(decodeIdentities));

  return identities;
});

const movedRanges = (sql: SqlClient.SqlClient, moves: readonly EventShift[]) =>
  sql`(select "from",by,coalesce(lead("from") over (order by "from",by),2147483647) as until
    from jsonb_to_recordset(${JSON.stringify([{ from: 0, by: 0 }, ...moves])}::jsonb)
      as shift("from" integer,by integer)) shift`;

function holdsTheSameEvents(before: Identities, after: Identities, moves: readonly EventShift[]) {
  return before.every((event, ordinal) => {
    const now = after[currentOrdinal([moves], 0, ordinal)];

    return now?.place === event.place && (!event.isCall || now.text === event.text);
  });
}

const moveActivity = Effect.fnUntraced(function* (
  owner: UserId,
  session: typeof SessionId.Type,
  moves: readonly EventShift[],
) {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`update history_activity a set event=a.event+shift.by
    from ${movedRanges(sql, moves)}
    where a.owner=${owner} and a.session=${session} and shift.by>0
      and a.event>=shift."from" and a.event<shift.until`;
});

const saveEvents = Effect.fnUntraced(function* (owner: UserId, session: typeof SessionId.Type) {
  const sql = yield* SqlClient.SqlClient;

  const [{ bytes }] = yield* sql`with saved as (
      insert into history_events as e
        (owner,session,ordinal,kind,body,prompt,details,record_receipts)
      select owner,session,ordinal,kind,body,prompt,details,record_receipts
      from history_replacement_events where owner=${owner} and session=${session}
      order by ordinal
      on conflict(owner,session,ordinal) do update
      set kind=excluded.kind,body=excluded.body,prompt=excluded.prompt,details=excluded.details,
          record_receipts=excluded.record_receipts
      where (e.kind,e.body,e.prompt,e.details,e.record_receipts) is distinct from
        (excluded.kind,excluded.body,excluded.prompt,excluded.details,excluded.record_receipts)
      returning octet_length(body) as bytes
    ) select coalesce(sum(bytes),0)::integer as bytes from saved`.pipe(Effect.flatMap(decodeSaved));

  return bytes;
});

export const finishReplacement = Effect.fnUntraced(function* (
  owner: UserId,
  session: typeof SessionId.Type,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* lockHistory(owner);

  const [complete] = yield* sql`select s.events as before,r.events as after
    from history_sessions s join history_replacements r using(owner,session)
    where owner=${owner} and session=${session} and r.events=r.target and r.pending=0
    for update`.pipe(Effect.flatMap(decodeLengths));

  if (!complete) {
    return 0;
  }

  const before = yield* readIdentities("history_events", owner, session, complete.before);

  const after = yield* readIdentities("history_replacement_events", owner, session, complete.after);

  const moves = findMoves(before, after);
  const keepsActivity = holdsTheSameEvents(before, after, moves);
  const bytes = yield* saveEvents(owner, session);

  const activity = keepsActivity
    ? sql`activity_events=least(greatest(h.activity_events,h.previous_activity_events),${moves[0]?.from ?? null}::integer)`
    : sql`activity_reader=0,activity_events=0,activity_rows=0`;

  yield* sql`update history_sessions h set pieces=r.pieces,chain=r.chain,events=r.events,
      target=r.target,ended_short=false,pending=0,started_at=r.started_at,active_at=r.active_at,prompts=r.prompts,
      reply=r.reply,parent=r.parent,folder=r.folder,fork_of=r.fork_of,
      scratch_project=case when r.folder=h.folder then h.scratch_project end,
      repository=case when r.folder is not distinct from h.folder
        then coalesce(h.repository,r.repository) else r.repository end,
      read_events=0,compared_events=0,
      ${activity},previous_activity_events=0,activity_chain='',
      unshared=array(select o.ordinal+shift.by from unnest(h.unshared) o(ordinal)
        join ${movedRanges(sql, moves)}
          on o.ordinal>=shift."from" and o.ordinal<shift.until order by 1),
      replaced=h.replaced+1,
      moves=h.moves||${JSON.stringify(moves.length > 0 ? [moves] : [])}::jsonb
    from history_replacements r
    where h.owner=${owner} and h.session=${session} and r.owner=h.owner and r.session=h.session`;

  yield* sql`delete from history_parts where owner=${owner} and session=${session}`;
  yield* sql`delete from history_replacements where owner=${owner} and session=${session}`;
  yield* keepsActivity ? moveActivity(owner, session, moves) : detachActivity(owner, session);
  yield* separateCodexCopies(owner, [session]);
  yield* matchSession(owner, session);
  yield* joinConversation(owner, session);

  return bytes;
});
