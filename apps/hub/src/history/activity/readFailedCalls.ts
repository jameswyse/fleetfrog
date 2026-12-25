import { Effect, Schema, Struct } from "effect";
import { SqlClient } from "effect/sql";

import { FailedCalls } from "@fleetfrog/protocol/domain/activityReport";
import { ToolFailure } from "@fleetfrog/protocol/domain/history";

import { callSummary, mainArgument } from "../callSummary.ts";
import { hasPhrase, matchedText } from "../searchText.ts";
import { isoTime } from "../sessionHeader.ts";
import { chosenCalls } from "./chosenCalls.ts";

import type { FailedCallsRead } from "@fleetfrog/protocol/domain/activityReport";

import type { HistoryReader } from "../visibleHistory.ts";

const outputOpening = 200;
const outputEnding = 400;

const decodePage = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct(Struct.pick(FailedCalls.fields, ["calls", "uncounted"]))]),
);

export const readFailedCalls = Effect.fnUntraced(function* (
  reader: HistoryReader,
  read: FailedCallsRead,
) {
  const sql = yield* SqlClient.SqlClient;
  const { outcome, text, before, limit } = read;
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

  const mentioned = text
    ? sql`exists(select 1 from history_events e where e.owner=c.owner and e.session=c.session
        and e.ordinal=c.ordinal and ${hasPhrase(sql, mainArgument(sql), text)})`
    : sql`true`;

  const input = text ? matchedText(sql, text, mainArgument(sql)).snippet : callSummary(sql);

  const newestFirst = sql`c.at desc,c.session desc,c.ordinal desc`;

  const [page] = yield* sql`with page as (
      select s.owner,s.session,s.title,s.tool as agent,s.project,s.machine,s.numbering,
        c.ordinal,c.at,c.model,c.tool,c.programs,c.outcome
      from ${from} join retained_history_sessions s using(owner,session)
      where ${areChosen} and ${older} and ${mentioned}
      order by ${newestFirst} limit ${limit + 1}
    ), described as (
      select c.session,c.title,c.agent,c.project,c.machine,c.numbering,c.ordinal,
        ${isoTime(sql, sql`c.at`)} as at,c.model,c.tool,c.programs,${input} as input,
        c.outcome,recorded."exitCode",recorded.error,result.output
      from page c join history_events e using(owner,session,ordinal)
        left join lateral (
          select a.details->'exitCode' as "exitCode",a.details->>'error' as error
          from history_activity a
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
    )
    select (select coalesce(json_agg(c order by ${newestFirst}),'[]') from described c) as calls,
      (select count(*)::int from retained_history_sessions s where ${uncounted}) as uncounted`.pipe(
    Effect.flatMap(decodePage),
  );

  const calls = page.calls.slice(0, limit);
  const last = page.calls.length > limit ? calls.at(-1) : undefined;

  return {
    calls,
    before: last ? `${last.at}/${last.session}/${last.ordinal}` : null,
    uncounted: page.uncounted,
  };
});
