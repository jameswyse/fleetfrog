import { DateTime, Effect, Schema, Struct } from "effect";
import { SqlClient } from "effect/sql";

import { wholeDays } from "@fleetfrog/protocol/domain/calendarDay";
import { SessionId } from "@fleetfrog/protocol/domain/history";
import { InsightOverview, previousPeriod } from "@fleetfrog/protocol/domain/insights";

import { pricedUsage } from "../../usage/pricedUsage.ts";
import { usageSelection } from "../../usage/readUsage.ts";
import { periodOf } from "../activity/activityGroups.ts";
import { measuredRuns } from "../addedWorkingTime.ts";
import { threadKey } from "../apps/sessionApps.ts";
import { t3Code } from "../apps/t3Code.ts";
import { isEarlierCopy, latestCopy } from "../copies/conversationCopies.ts";
import { workingTime } from "../timeline/promptActivity.ts";
import { readableBy, visibleHistory } from "../visibleHistory.ts";

import type { InsightsRead } from "@fleetfrog/protocol/domain/insights";

import type { HistoryReader } from "../visibleHistory.ts";

const fields = InsightOverview.fields.current.fields;

const decode = Schema.decodeUnknownEffect(
  Schema.Tuple([
    Schema.Struct({
      periods: Schema.Array(
        Schema.Struct({
          current: Schema.Boolean,
          sessions: fields.sessions,
          threads: fields.threads,
          tokens: fields.tokens,
          cost: fields.cost,
          unpriced: fields.unpriced,
        }),
      ),
      modelChoices: InsightOverview.fields.modelChoices,
      days: InsightOverview.fields.days,
      spanning: Schema.Array(
        Schema.Struct({
          session: SessionId,
          events: Schema.Int,
          startedAt: Schema.Finite,
          current: Schema.Boolean,
          previous: Schema.Boolean,
        }),
      ),
      uncounted: Schema.Int,
      incomplete: Schema.Boolean,
    }),
  ]),
);

export const readInsightOverview = Effect.fnUntraced(function* (
  reader: HistoryReader,
  read: InsightsRead,
) {
  const sql = yield* SqlClient.SqlClient;
  const visible = yield* visibleHistory(reader, read.project ? [read.project] : undefined);
  const range = { ...read, from: previousPeriod(read).from };
  const { local, where, chosen, claudeCoverage } = usageSelection(sql, reader, visible, range);
  const choices = usageSelection(sql, reader, visible, Struct.omit(read, ["model"]));
  const { localTime } = periodOf(sql, range);
  const first = localTime(sql`s.started_at`);
  const last = localTime(sql`s.active_at`);

  const model =
    read.model === undefined
      ? sql``
      : sql`and exists(
    select 1 from usage u where u.conversation=s.session and u.day between p.first and p.last
  )`;

  const [report] = yield* sql`with periods as (
      select true as current,${read.from}::date as first,${read.to}::date as last
      union all select false,${range.from}::date,${read.from}::date-1
    ), usage as materialized (
      select ${local}::date as day,u.cost,u.unpriced,u.input+u.cache_read+u.cache_write+u.output as tokens,
        coalesce(${latestCopy(sql, reader, "s")},s.session) as conversation
      from (${pricedUsage(sql)}) u join retained_history_sessions s using(owner,session)
      where ${where}
    ), threads as (
      select distinct on (conversation) coalesce(${latestCopy(sql, reader, "s")},s.session) as conversation,t.thread
      from history_threads t join retained_history_sessions s using(owner,session)
      where ${readableBy(sql, reader, "s")} and t.current and (not t.inferred or ${reader.projects === "all"})
        and starts_with(t.thread,${threadKey(t3Code, "")})
      order by conversation,s.copy_of is null desc,s.active_at desc nulls last,s.session
    ), selected as materialized (
      select p.current,s.session,h.read_events as events,case when h.read_events>0 then s.worked else 0 end as worked,
        ${first}::date as day,
        case when p.current then ${first}::date<>${last}::date
          else ${first}::date<p.first or ${last}::date>p.last end as spanning,
        extract(epoch from s.started_at)*1000 as started,
        t.thread
      from retained_history_sessions s join history_sessions h using(owner,session)
      cross join periods p left join threads t on t.conversation=s.session
      where ${sql.and([visible, ...chosen])} and not ${isEarlierCopy(sql, reader, "s")}
        and ${first}::date<=p.last and ${last}::date>=p.first ${model}
    ), counts as (
      select current,count(*) as sessions,count(distinct thread) as threads from selected group by current
    ), amounts as (
      select p.current,sum(u.tokens) as tokens,sum(u.cost) as cost,sum(u.unpriced) as unpriced
      from periods p join usage u on u.day between p.first and p.last group by p.current
    ), summary as (
      select current,coalesce(sessions,0) as sessions,coalesce(threads,0) as threads,
        coalesce(tokens,0) as tokens,cost,coalesce(unpriced,0) as unpriced
      from periods left join counts using(current) left join amounts using(current)
    ), daily as (
      select to_char(day,'YYYY-MM-DD') as start,coalesce(worked,0) as worked,cost,coalesce(unpriced,0) as unpriced
      from (select day,sum(worked) as worked from selected where not spanning group by day) w
      full join (select day,sum(cost) as cost,sum(unpriced) as unpriced from usage group by day) u using(day)
    ), spanning as (
      select session,events,started as "startedAt",bool_or(current) as current,bool_or(not current) as previous
      from selected where spanning and worked>0 group by session,events,started
    )
    select (select json_agg(summary) from summary) as periods,
      array(select distinct u.model from history_usage u join retained_history_sessions s using(owner,session)
        where ${choices.where}) as "modelChoices",
      coalesce((select json_agg(daily) from daily),'[]') as days,
      coalesce((select json_agg(spanning) from spanning),'[]') as spanning,
      (select count(*)::int from retained_history_sessions s where ${sql.and([visible, ...chosen])}
        and (not s.counted or not s.calls_prepared or exists(
          select 1 from history_sessions h where h.owner=s.owner and h.session=s.session and h.read_events<h.events
        )) and ${periodOf(sql, range).overlaps}) as uncounted,
      (${claudeCoverage}) is not null as incomplete`.pipe(Effect.flatMap(decode));

  const days = new Map(report.days.map((day) => [day.start, day]));

  if (report.spanning.length > 0) {
    const zone = DateTime.zoneMakeNamedUnsafe(read.timeZone);
    const bounds = wholeDays(range, zone);
    const lower = Date.parse(bounds.from ?? range.from);
    const upper = Date.parse(bounds.to ?? range.to);

    const { changed, activity } = yield* measuredRuns(
      reader.owner,
      report.spanning.map((session) => ({ ...session, read: 0 })),
    );

    const dayEnds = new Map<string, number>();
    const periods = new Map(report.spanning.map((row) => [row.session, row]));

    for (const { session, runs } of changed) {
      const period = periods.get(session);

      for (const run of runs) {
        const duration = workingTime(run, activity.get(run));

        if (!duration || run.at === null) {
          continue;
        }

        const end = Math.min(upper, run.at + duration);

        for (let at = Math.max(lower, run.at); at < end;) {
          const zoned = DateTime.setZone(DateTime.makeUnsafe(at), zone);
          const start = DateTime.formatIsoDate(zoned);

          const until =
            dayEnds.get(start) ?? DateTime.toEpochMillis(DateTime.endOf(zoned, "day")) + 1;

          dayEnds.set(start, until);
          const next = Math.min(end, until);
          const day = days.get(start) ?? { start, worked: 0, cost: null, unpriced: 0 };

          if (start >= read.from ? period?.current : period?.previous) {
            days.set(start, { ...day, worked: day.worked + (next - at) });
          }

          at = next;
        }
      }
    }
  }

  const all = [...days.values()];
  const currentDays = all.filter((day) => day.start >= read.from);

  const period = (current: boolean) => {
    const totals = report.periods.find((row) => row.current === current);

    const rows = current ? currentDays : all.filter((day) => day.start < read.from);
    const worked = rows.reduce((sum, day) => sum + day.worked, 0);

    return { ...totals, worked };
  };

  return yield* Schema.decodeUnknownEffect(InsightOverview)({
    current: period(true),
    previous: period(false),
    modelChoices: report.modelChoices,
    days: currentDays,
    uncounted: report.uncounted,
    incomplete: report.incomplete,
  });
});
