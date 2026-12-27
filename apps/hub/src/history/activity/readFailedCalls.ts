import { Effect, Schema, Struct } from "effect";
import { SqlClient } from "effect/sql";

import { FailedCalls } from "@fleetfrog/protocol/domain/activityReport";
import { ToolFailure } from "@fleetfrog/protocol/domain/history";

import { callSummary, mainArgument } from "../callSummary.ts";
import { hasPhrase, matchedText } from "../searchText.ts";
import { isoTime } from "../sessionHeader.ts";
import { chosenCalls } from "./chosenCalls.ts";
import { failureDetails } from "./failureDetails.ts";

import type { FailedCallsRead } from "@fleetfrog/protocol/domain/activityReport";

import type { HistoryReader } from "../visibleHistory.ts";

const decodePage = Schema.decodeUnknownEffect(
  Schema.Tuple([
    Schema.Struct({
      ...Struct.pick(FailedCalls.fields, ["calls", "uncounted"]),
      reasons: Schema.NullOr(FailedCalls.fields.reasons.schema),
    }),
  ]),
);

export const readFailedCalls = Effect.fnUntraced(function* (
  reader: HistoryReader,
  read: FailedCallsRead,
) {
  const sql = yield* SqlClient.SqlClient;
  const { outcome, reason, text, before, limit } = read;
  const outcomes = outcome ? [outcome] : ToolFailure.fields.outcome.literals;

  const {
    from,
    areChosen: areFailures,
    uncounted,
  } = yield* chosenCalls(reader, read, sql.in("c.outcome", outcomes));

  const areChosen = reason === undefined ? areFailures : sql`${areFailures} and c.reason=${reason}`;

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

  const summarised = [reason, text, before].every((filter) => filter === undefined);

  const reasons = sql`(with newest as (
      select distinct on (reason) owner,session,ordinal,tool,reason,
        count(*) over (partition by reason)::int as calls
      from failures c order by reason,${newestFirst}
    )
    select coalesce(json_agg(json_build_object('reason',c.reason,'calls',c.calls,
      'example',json_build_object('session',c.session,'numbering',s.numbering,'ordinal',c.ordinal,'tool',c.tool,
        'input',${callSummary(sql)},'output',result.output)
      ) order by c.reason is null,c.calls desc,c.reason),'[]')
    from newest c join retained_history_sessions s using(owner,session)
      join history_events e using(owner,session,ordinal)
      ${failureDetails(sql, { opening: 80, ending: 120 })})`;

  const [page] = yield* sql`with failures as (
      select c.owner,c.session,c.ordinal,c.at,c.model,c.tool,c.programs,c.outcome,c.reason,c.duration_ms
      from ${from} where ${areChosen}
    ), page as (
      select * from failures c where ${older} and ${mentioned}
      order by ${newestFirst} limit ${limit + 1}
    ), described as (
      select c.session,s.title,s.tool as agent,s.project,s.machine,s.numbering,c.ordinal,
        ${isoTime(sql, sql`c.at`)} as at,c.model,c.tool,c.programs,${input} as input,
        c.outcome,recorded."exitCode",recorded.error,result.output,c.reason,
        case when c.outcome='timed-out' then c.duration_ms end as "durationMs"
      from page c join retained_history_sessions s using(owner,session)
        join history_events e using(owner,session,ordinal)
        ${failureDetails(sql, { opening: 200, ending: 400 })}
    )
    select (select coalesce(json_agg((to_jsonb(c) - 'durationMs') ||
        case when c."durationMs" is null then '{}'::jsonb
          else jsonb_build_object('durationMs',c."durationMs") end order by ${newestFirst}),'[]') from described c) as calls,
      ${summarised ? reasons : sql`null`} as reasons,
      (select count(*)::int from retained_history_sessions s where ${uncounted}) as uncounted`.pipe(
    Effect.flatMap(decodePage),
  );

  const calls = page.calls.slice(0, limit);
  const last = page.calls.length > limit ? calls.at(-1) : undefined;

  return {
    calls,
    ...(page.reasons && { reasons: page.reasons }),
    before: last ? `${last.at}/${last.session}/${last.ordinal}` : null,
    uncounted: page.uncounted,
  };
});
