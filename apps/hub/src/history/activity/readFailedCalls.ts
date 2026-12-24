import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { FailedCalls } from "@fleetfrog/protocol/domain/activityReport";
import { ToolFailure } from "@fleetfrog/protocol/domain/history";

import { callSummary } from "../callSummary.ts";
import { isoTime } from "../sessionHeader.ts";
import { chosenCalls } from "./chosenCalls.ts";

import type { FailedCallsRead } from "@fleetfrog/protocol/domain/activityReport";

import type { HistoryReader } from "../visibleHistory.ts";

const outputOpening = 200;
const outputEnding = 400;

const decodeCalls = Schema.decodeUnknownEffect(FailedCalls.fields.calls);

const decodeCount = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ uncounted: FailedCalls.fields.uncounted })]),
);

export const readFailedCalls = Effect.fnUntraced(function* (
  reader: HistoryReader,
  read: FailedCallsRead,
) {
  const sql = yield* SqlClient.SqlClient;
  const { outcome, before, limit } = read;
  const outcomes = outcome ? [outcome] : ToolFailure.fields.outcome.literals;

  const { from, areChosen, uncounted } = yield* chosenCalls(
    reader,
    read,
    sql.in("c.outcome", outcomes),
  );

  const [at, session, ordinal] = before?.split("/") ?? [];

  const older = before
    ? sql`(c.at,c.session,c.ordinal)<(${at}::timestamptz,${session}::uuid,${ordinal}::bigint)`
    : sql`true`;

  const newestFirst = sql`c.at desc,c.session desc,c.ordinal desc`;

  const found = yield* sql`with c as (
      select s.owner,s.session,s.title,s.tool as agent,s.project,s.machine,s.numbering,
        c.ordinal,c.at,c.model,c.tool,c.program,c.outcome
      from ${from} where ${areChosen} and ${older}
      order by ${newestFirst} limit ${limit + 1}
    )
    select c.session,c.title,c.agent,c.project,c.machine,c.numbering,c.ordinal,
      ${isoTime(sql, sql`c.at`)} as at,c.model,c.tool,c.program,${callSummary(sql)} as input,
      c.outcome,recorded."exitCode",result.output
    from c join history_events e using(owner,session,ordinal)
      left join lateral (
        select a.details->'exitCode' as "exitCode" from history_activity a
        where a.owner=c.owner and a.session=c.session and a.source='log' and a.kind='tool'
          and a.key=e.details::json->>'call' and a.reader>0 limit 1
      ) recorded on true
      left join lateral (
        select case when length(r.body)>${outputOpening + outputEnding}::integer
          then left(r.body,${outputOpening}::integer) || E'\n…\n' || right(r.body,${outputEnding}::integer)
          else r.body end as output
        from history_events r where r.owner=c.owner and r.session=c.session and r.kind='result'
          and r.details::json->>'call'=e.details::json->>'call' and r.ordinal>c.ordinal
        order by r.ordinal limit 1
      ) result on true
    order by ${newestFirst}`.pipe(Effect.flatMap(decodeCalls));

  const [counted] =
    yield* sql`select count(*)::int as uncounted from retained_history_sessions s where ${uncounted}`.pipe(
      Effect.flatMap(decodeCount),
    );

  const calls = found.slice(0, limit);
  const last = found.length > limit ? calls.at(-1) : undefined;

  return {
    calls,
    before: last ? `${last.at}/${last.session}/${last.ordinal}` : null,
    ...counted,
  };
});
