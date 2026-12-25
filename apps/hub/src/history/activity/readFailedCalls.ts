import { Effect, Schema, Struct } from "effect";
import { SqlClient } from "effect/sql";

import { FailedCalls } from "@fleetfrog/protocol/domain/activityReport";
import { ToolFailure } from "@fleetfrog/protocol/domain/history";

import { callSummary, mainArgument } from "../callSummary.ts";
import { hasPhrase, matchedText } from "../searchText.ts";
import { isoTime } from "../sessionHeader.ts";
import { chosenCalls } from "./chosenCalls.ts";
import { failureDetails } from "./failureDetails.ts";
import { readFailureReasons } from "./readFailureReasons.ts";

import type { FailedCallsRead } from "@fleetfrog/protocol/domain/activityReport";

import type { HistoryReader } from "../visibleHistory.ts";

const decodePage = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct(Struct.pick(FailedCalls.fields, ["calls", "uncounted"]))]),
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

  const readPage = sql`with page as (
      select s.owner,s.session,s.title,s.tool as agent,s.project,s.machine,s.numbering,
        c.ordinal,c.at,c.model,c.tool,c.programs,c.outcome,c.reason
      from ${from} where ${areChosen} and ${older} and ${mentioned}
      order by ${newestFirst} limit ${limit + 1}
    ), described as (
      select c.session,c.title,c.agent,c.project,c.machine,c.numbering,c.ordinal,
        ${isoTime(sql, sql`c.at`)} as at,c.model,c.tool,c.programs,${input} as input,
        c.outcome,recorded."exitCode",recorded.error,result.output,c.reason
      from page c join history_events e using(owner,session,ordinal)
        ${failureDetails(sql, { opening: 200, ending: 400 })}
    )
    select (select coalesce(json_agg(c order by ${newestFirst}),'[]') from described c) as calls,
      (select count(*)::int from retained_history_sessions s where ${uncounted}) as uncounted`.pipe(
    Effect.flatMap(decodePage),
  );

  const summarised = [reason, text, before].every((filter) => filter === undefined);

  const { page, reasons } = yield* Effect.all(
    {
      page: Effect.map(readPage, ([found]) => found),
      reasons: summarised ? readFailureReasons({ from, areChosen }) : Effect.succeed(null),
    },
    { concurrency: 2 },
  );

  const calls = page.calls.slice(0, limit);
  const last = page.calls.length > limit ? calls.at(-1) : undefined;

  return {
    calls,
    ...(reasons && { reasons }),
    before: last ? `${last.at}/${last.session}/${last.ordinal}` : null,
    uncounted: page.uncounted,
  };
});
