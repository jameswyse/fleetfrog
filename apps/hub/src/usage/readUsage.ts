import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { HistoryTool } from "@fleetfrog/protocol/domain/history";
import { UsageGroup, UsageReport } from "@fleetfrog/protocol/domain/usage";

import { readableBy, visibleHistory, type HistoryReader } from "../history/visibleHistory.ts";
import { rates } from "./prices.ts";

import type { Statement } from "effect/sql";

import type { UsageRead } from "@fleetfrog/protocol/domain/usage";

const decodeReport = Schema.decodeUnknownEffect(
  Schema.Tuple([
    Schema.Struct({
      totals: Schema.Array(
        Schema.Struct({
          ...UsageGroup.fields,
          agent: Schema.NullOr(HistoryTool),
          level: Schema.Literals(["group", "agent", "total"]),
        }),
      ),
      series: UsageReport.fields.series,
      topSessions: UsageReport.fields.topSessions,
      uncounted: UsageReport.fields.uncounted,
    }),
  ]),
);

const ratesJson = JSON.stringify(rates);
const dateSuffix = String.raw`-\d{4}-?\d{2}-?\d{2}$`;

const topSessionCount = 10;

const usageReport = Effect.fnUntraced(function* (
  reader: HistoryReader,
  visible: Statement.Fragment,
  { from, to, timeZone, by, ...filters }: UsageRead,
) {
  const sql = yield* SqlClient.SqlClient;
  const step = from === to ? "hour" : "day";
  const format = from === to ? 'YYYY-MM-DD"T"HH24:00' : "YYYY-MM-DD";
  const local = sql`(u.start at time zone ${timeZone}::text)`;

  const groupings = {
    project: sql`s.project`,
    machine: sql`s.machine`,
    model: sql`u.model`,
    agent: sql`s.tool`,
    day: sql`to_char(${local},'YYYY-MM-DD')`,
  };

  const chosenSessions = [
    filters.project !== undefined && sql`s.project is not distinct from ${filters.project}::text`,
    filters.machine !== undefined && sql`s.machine=${filters.machine}`,
    filters.agent !== undefined && sql`s.tool=${filters.agent}`,
  ].filter((condition) => condition !== false);

  const chosenModel =
    filters.model === undefined ? [] : [sql`u.model is not distinct from ${filters.model}::text`];

  const rows = sql`select u.session,s.tool as agent,${groupings[by]} as id,
      to_char(date_trunc(${step},${local}),${format}) as bucket,
      u.input,u.cache_read,u.cache_write,u.output,u.reasoning,
      (u.input*p.input+u.cache_read*p."cacheRead"+(u.cache_write-u.cache_write_hour)*p."cacheWrite"
        +u.cache_write_hour*p."cacheWriteHour"+u.output*p.output)/1000000 as cost,
      (u.cache_read*(p.input-p."cacheRead")-(u.cache_write-u.cache_write_hour)*(p."cacheWrite"-p.input)
        -u.cache_write_hour*(p."cacheWriteHour"-p.input))/1000000 as saving,
      case when p.model is null then u.input+u.cache_read+u.cache_write+u.output else 0 end as unpriced
    from history_usage u join retained_history_sessions s using(owner,session)
    left join prices p on p.model=regexp_replace(u.model,${dateSuffix},'')
      and p.speed=coalesce(u.speed,'standard') and p."promptOver"=u.prompt_over
    where ${sql.and([
      visible,
      sql`u.start>=(${from}::date - 1)::timestamp at time zone 'UTC'`,
      sql`u.start<(${to}::date + 2)::timestamp at time zone 'UTC'`,
      sql`${local}::date between ${from}::date and ${to}::date`,
      ...chosenSessions,
      ...chosenModel,
    ])}`;

  const [{ totals, series, topSessions, uncounted }] =
    yield* sql`with recursive prices as materialized (
      select * from jsonb_to_recordset(${ratesJson}::jsonb) as r(
        model text,speed text,"promptOver" integer,input numeric,"cacheRead" numeric,
        "cacheWrite" numeric,"cacheWriteHour" numeric,output numeric
      )
    ), rows as materialized (${rows}),
    totals as (
      select id,agent,
        case when grouping(id)=0 then 'group' when grouping(agent)=0 then 'agent' else 'total' end as level,
        count(distinct session) as sessions,
        coalesce(sum(input),0) as input,
        coalesce(sum(cache_read),0) as "cacheRead",
        coalesce(sum(cache_write),0) as "cacheWrite",
        coalesce(sum(output),0) as output,
        sum(reasoning) as reasoning,
        sum(cost) as cost,sum(saving) as "cacheSaving",coalesce(sum(unpriced),0) as unpriced
      from rows group by grouping sets ((id),(agent),())
    ), series as (
      select bucket as start,id,sum(input+cache_read+cache_write+output) as tokens,
        sum(cost) as cost,sum(unpriced) as unpriced
      from rows group by bucket,id
    ), spent as (
      select session,sum(input+cache_read+cache_write+output) as tokens,
        sum(cost) as cost,sum(unpriced) as unpriced
      from rows group by session
    ), parents as (
      select s.session,p.session as parent
      from retained_history_sessions s join retained_history_sessions p on p.session=s.parent
      where s.owner=${reader.owner} and ${readableBy(sql, reader, "p")}
    ), ancestors as (
      select session as spender,session from spent
      union
      select a.spender,p.parent from ancestors a join parents p using(session)
    ), conversations as (
      select a.session,sum(tokens) as tokens,sum(cost) as cost,sum(unpriced) as unpriced
      from spent join ancestors a on a.spender=spent.session
      where not exists(select 1 from parents p where p.session=a.session)
      group by a.session
    ), ranked as (
      select *,row_number() over (order by cost desc nulls last,tokens desc,session) as by_cost,
        row_number() over (order by tokens desc,session) as by_tokens
      from conversations
    ), top as (
      select r.*,s.title,s.project,s.machine,s.tool as agent
      from ranked r join retained_history_sessions s on s.owner=${reader.owner} and s.session=r.session
      where least(by_cost,by_tokens)<=${topSessionCount}
    )
    select (select json_agg(totals) from totals) as totals,
      (select coalesce(json_agg(series order by start),'[]') from series) as series,
      (select json_build_object(
        'cost',coalesce(json_agg(top order by by_cost) filter (where by_cost<=${topSessionCount}),'[]'),
        'tokens',coalesce(json_agg(top order by by_tokens) filter (where by_tokens<=${topSessionCount}),'[]')
      ) from top) as "topSessions",
      (select count(*)::int from retained_history_sessions s
        where ${sql.and([visible, sql`not s.counted`, ...chosenSessions])}) as uncounted`.pipe(
      Effect.flatMap(decodeReport),
    );

  const level = (name: (typeof totals)[number]["level"]) =>
    totals.flatMap(({ level: found, agent, ...group }) =>
      found === name ? [name === "agent" ? { ...group, id: agent } : group] : [],
    );

  return yield* Schema.decodeUnknownEffect(UsageReport)({
    total: level("total")[0],
    agents: level("agent"),
    groups: level("group"),
    series,
    topSessions,
    uncounted,
  });
});

export const readUsage = Effect.fnUntraced(function* (reader: HistoryReader, read: UsageRead) {
  const visible = yield* visibleHistory(reader, read.project ? [read.project] : undefined);

  return yield* usageReport(reader, visible, read);
});
