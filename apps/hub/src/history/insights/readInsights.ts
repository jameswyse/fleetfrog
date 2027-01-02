import { Effect, Schema, Struct } from "effect";
import { SqlClient } from "effect/sql";

import {
  InsightChoices,
  ModelInsight,
  ToolInsight,
  TurnTime,
  previousPeriod,
} from "@fleetfrog/protocol/domain/insights";

import { pricedUsage } from "../../usage/pricedUsage.ts";
import { usageFromJson } from "../../usage/usageTotals.ts";
import { activityCopies } from "../activity/activityCopies.ts";
import { periodOf, periodGroupings, rankedExample } from "../activity/activityGroups.ts";
import { chosenCalls } from "../activity/chosenCalls.ts";
import { chosenSessions, visibleHistory } from "../visibleHistory.ts";

import type { Statement } from "effect/sql";

import type { InsightsRead, StoredInsights } from "@fleetfrog/protocol/domain/insights";

import type { HistoryReader } from "../visibleHistory.ts";

const periodFlag = { current: Schema.Boolean };

const decodeTools = Schema.decodeUnknownEffect(
  Schema.Tuple([
    Schema.Struct({
      modelChoices: InsightChoices.fields.modelChoices,
      tools: Schema.Array(Schema.Struct({ ...periodFlag, ...ToolInsight.fields })),
    }),
  ]),
);

const decodeTurns = Schema.decodeUnknownEffect(
  Schema.Tuple([
    Schema.Struct({
      ...InsightChoices.fields,
      uncounted: Schema.Int,
      incomplete: Schema.Boolean,
      time: Schema.Array(Schema.Struct({ ...periodFlag, ...TurnTime.fields })),
      models: Schema.Array(Schema.Struct({ ...periodFlag, ...ModelInsight.fields })),
    }),
  ]),
);

function statistics(sql: SqlClient.SqlClient) {
  return sql`count(*)::int as count,count(duration)::int as timed,
    percentile_cont(0.5) within group(order by duration)::double precision as median,
    count(outcome)::int as known,(count(*) filter(where failed))::int as failed,
    ${rankedExample(sql, sql`duration`)} as longest,
    ${rankedExample(sql, sql`case when failed then at end`)} as failure`;
}

export const readToolInsights = Effect.fnUntraced(function* (
  reader: HistoryReader,
  read: InsightsRead,
) {
  const sql = yield* SqlClient.SqlClient;
  const range = { ...read, from: previousPeriod(read).from };
  const { model, ...scope } = range;
  const calls = yield* chosenCalls(reader, scope, sql`true`);

  const inCurrent = (at: Statement.Fragment) =>
    sql`${calls.localTime(at)}::date>=${read.from}::date`;

  const [report] = yield* sql`with available as materialized (
      select ${inCurrent(sql`c.at`)} as current,agent,tool,model,c.duration_ms as duration,
        c.outcome,c.outcome in ('failed','timed-out') as failed,c.reason,
        c.at,c.session,c.ordinal as event,c.numbering
      from ${calls.from} where ${calls.areChosen}
    ), tools as (
      select current,agent,tool,${statistics(sql)},sum(duration)::double precision as duration,
        (count(*) filter(where reason='nothing-found'))::int as "noMatch",
        (count(*) filter(where outcome='denied'))::int as denied
      from available ${model === undefined ? sql`` : sql`where model is not distinct from ${model}::text`}
      group by current,agent,tool
    )
    select array(select distinct model from available where current) as "modelChoices",
      coalesce((select json_agg(tools) from tools),'[]') as tools`.pipe(
    Effect.flatMap(decodeTools),
  );

  return report;
});

const insightContext = Effect.fnUntraced(function* (reader: HistoryReader, read: InsightsRead) {
  const sql = yield* SqlClient.SqlClient;
  const visible = yield* visibleHistory(reader);
  const selected = yield* visibleHistory(reader, read.project ? [read.project] : undefined);
  const range = { ...read, from: previousPeriod(read).from };
  const sessions = sql.and([selected, periodOf(sql, range).overlaps, ...chosenSessions(sql, read)]);

  const context = sql`
      array(select distinct repository from retained_history_sessions s where ${visible} and ${periodOf(sql, read).overlaps}) as repositories,
      array(select distinct machine from retained_history_sessions s where ${visible} and ${periodOf(sql, read).overlaps} and machine is not null) as machines,
      (select count(*)::int from retained_history_sessions s
        where ${sessions} and not s.calls_prepared) as uncounted,
      exists(select 1 from retained_history_sessions s
        where ${sessions} and s.calls_prepared and not s.ended_short and (not s.has_activity or s.events<s.target
          or exists(select 1 from history_sessions h where h.owner=s.owner and h.session=s.session
            and h.activity_events<h.events))) as incomplete`;

  return { context, sessions };
});

const readInsightFilters = Effect.fnUntraced(function* (
  reader: HistoryReader,
  read: InsightsRead,
  skills: boolean,
) {
  const sql = yield* SqlClient.SqlClient;
  const { context } = yield* insightContext(reader, read);

  const calls = skills
    ? yield* chosenCalls(reader, Struct.omit(read, ["model"]), sql`true`, "history_skill_loads")
    : null;

  const models = calls
    ? sql`array(select distinct c.model from ${calls.from} where ${calls.areChosen})`
    : sql`'{}'::text[]`;

  const [filters] = yield* sql`select ${models} as "modelChoices", '[]'::json as time,
    '[]'::json as models, ${context}`.pipe(Effect.flatMap(decodeTurns));

  return filters;
});

export const readTurnInsights = Effect.fnUntraced(function* (
  reader: HistoryReader,
  read: InsightsRead,
) {
  const sql = yield* SqlClient.SqlClient;
  const range = { ...read, from: previousPeriod(read).from };
  const { localTime, holds } = periodOf(sql, range);
  const { context, sessions } = yield* insightContext(reader, read);
  const inCurrent = (at: Statement.Fragment) => sql`${localTime(at)}::date>=${read.from}::date`;

  const turns = activityCopies(sql, reader, "turn", sql`c.details->>'outcome'`, holds, sessions);
  const usage = sql`buckets u`;

  const [report] = yield* sql`with available as materialized (
      select ${inCurrent(sql`a.happened`)} as current,s.tool as agent,s.project,
        ${periodGroupings(sql, localTime(sql`a.happened`)).week} as week,
        a.turn_model as model,a.outcome,a.outcome='failed' as failed,
        a.happened as at,a.key,a.session,a.event,s.numbering,
        case when a.until>a.at then (extract(epoch from a.until-a.at)*1000)::bigint end as elapsed,
        a.tool_ms,a.turn_usage
      from ${turns} a join retained_history_sessions s using(owner,session)
      where a.original and s.calls_prepared and ${sessions} and ${holds(sql`a.happened`)}
    ), turns as materialized (
      select * from available
        ${read.model === undefined ? sql`` : sql`where model is not distinct from ${read.model}::text`}
    ), buckets as materialized (
      select t.session,t.key,t.event,t.agent,t.current,t.model as name,t.outcome,t.failed,t.at,
        t.numbering,t.elapsed,u.*
      from turns t left join lateral (${usageFromJson(sql, sql`t.turn_usage`, sql`integer`)}) u on true
    ), timed as (
      select *,case when tool_ms is not null then elapsed end as duration from turns
    ), times as (
      select current,case when grouping(project)=0 then 'project' when grouping(week)=0 then 'week'
          else 'total' end as by,coalesce(project,week) as id,
        count(*) as count,count(duration) as timed,coalesce(sum(duration),0) as duration,
        coalesce(sum(tool_ms),0) as tools,${rankedExample(sql, sql`duration`)} as longest,
        case when grouping(project,week)=3 then ${rankedExample(sql, sql`nullif(tool_ms,0)`)} end as "longestTools",
        case when grouping(project,week)=3 then ${rankedExample(sql, sql`nullif(duration-tool_ms,0)`)} end as "longestOther"
      from timed group by grouping sets((current),(current,project),(current,week))
    ), measured as (
      select session,event,agent,current,name as model,outcome,failed,at,numbering,
        case when outcome='finished' then elapsed end as duration,
        case when sum(unpriced)=0 then sum(cost) end as cost
      from (${pricedUsage(sql, usage)}) p
      group by session,key,event,agent,current,name,outcome,failed,at,numbering,elapsed
    ), models as (
      select current,agent,model,${statistics(sql)},avg(cost) as cost,count(cost) as priced,
        ${rankedExample(sql, sql`cost`)} as costliest
      from measured group by current,agent,model
    )
    select array(select distinct model from available where current) as "modelChoices",
      coalesce((select json_agg(times) from times),'[]') as time,
      coalesce((select json_agg(models) from models),'[]') as models,
      ${context}`.pipe(Effect.flatMap(decodeTurns));

  return report;
});

export function insightsReport({
  tools: { tools, modelChoices },
  turns: { time, models, ...choices },
}: {
  tools: Effect.Success<ReturnType<typeof readToolInsights>>;
  turns: Effect.Success<ReturnType<typeof readTurnInsights>>;
}) {
  const period = (now: boolean) => ({
    tools: tools.flatMap(({ current, ...row }) => (current === now ? [row] : [])),
    time: time.flatMap(({ current, ...row }) => (current === now ? [row] : [])),
    models: models.flatMap(({ current, ...row }) => (current === now ? [row] : [])),
  });

  return {
    ...choices,
    modelChoices: [...new Set([...choices.modelChoices, ...modelChoices])],
    current: period(true),
    previous: period(false),
  };
}

export const readInsightSection = Effect.fnUntraced(function* (
  reader: HistoryReader,
  scope: InsightsRead,
  part: keyof StoredInsights,
) {
  return insightsReport({
    tools:
      part === "tools" ? yield* readToolInsights(reader, scope) : { tools: [], modelChoices: [] },
    turns:
      part === "turns"
        ? yield* readTurnInsights(reader, scope)
        : yield* readInsightFilters(reader, scope, part === "filters"),
  });
});
