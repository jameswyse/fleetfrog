import { Effect, Schema, Struct } from "effect";
import { SqlClient } from "effect/sql";

import { SessionCost, StartedTotals } from "@fleetfrog/protocol/domain/history";

import { familyTotals } from "../../usage/sessionTotals.ts";
import { openSession } from "../openSession.ts";
import { isoTime, startedCount } from "../sessionHeader.ts";
import { readableBy } from "../visibleHistory.ts";
import { costOf } from "./runTotals.ts";

import type { HistoryRead } from "@fleetfrog/protocol/domain/history";

import type { HistoryReader } from "../visibleHistory.ts";

const decodeStarted = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      ...Struct.omit(StartedTotals.value.fields, ["cost"]),
      known: Schema.NullOr(SessionCost.fields.known),
      complete: SessionCost.fields.complete,
    }),
  ),
);

export const readStartedTotals = Effect.fnUntraced(function* (
  reader: HistoryReader,
  { session }: HistoryRead["StartedTotals"],
) {
  const sql = yield* SqlClient.SqlClient;
  yield* openSession(reader, session);

  const startedAt = sql`greatest(s.started_at,copied.until)`;

  const started = yield* sql`select s.session,s.title,s.tool,s.machine,
      case when s.parent is null then 'app' else 'subagent' end as kind,
      ${isoTime(sql, startedAt)} as "startedAt",${isoTime(sql, sql`s.active_at`)} as "activeAt",
      ${startedCount(sql, readableBy(sql, reader, "c"))},t.known,t.complete
    from (${familyTotals(sql, reader, sql`s.starter=${session}`)}) t
    join retained_history_sessions s on s.owner=${reader.owner} and s.session=t.session
    left join (
      select r.session,max(r.at) as until
      from history_responses p join history_responses r using(owner,key)
      where p.owner=${reader.owner} and p.session=${session} group by r.session
    ) copied on copied.session=s.session
    order by ${startedAt} nulls last,s.session`.pipe(Effect.flatMap(decodeStarted));

  return started.map(({ known, complete, ...run }): StartedTotals[number] => ({
    ...run,
    cost: costOf({ known, complete }),
  }));
});
