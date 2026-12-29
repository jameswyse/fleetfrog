import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { HistoryTool } from "@fleetfrog/protocol/domain/history";
import { UsageGroup, UsageReport } from "@fleetfrog/protocol/domain/usage";

import { latestCopy } from "../history/copies/conversationCopies.ts";
import {
  chosenSessions,
  readableBy,
  visibleHistory,
  type HistoryReader,
} from "../history/visibleHistory.ts";
import { pricedUsage } from "./pricedUsage.ts";
import { wholeCosts } from "./sessionTotals.ts";
import { bucketMillis } from "./usageCounter.ts";

import type { Statement } from "effect/sql";

import type { UsageRead } from "@fleetfrog/protocol/domain/usage";

const decodeReport = Schema.decodeUnknownEffect(
  Schema.Tuple([
    Schema.Struct({
      totals: Schema.Array(
        Schema.Struct({
          ...UsageGroup.fields,
          agent: Schema.NullOr(HistoryTool),
          hasFast: Schema.Boolean,
          level: Schema.Literals(["group", "agent", "total"]),
        }),
      ),
      series: UsageReport.fields.series,
      topSessions: UsageReport.fields.topSessions,
      uncounted: UsageReport.fields.uncounted,
      claudeUsageMayBeIncompleteBefore: UsageReport.fields.claudeUsageMayBeIncompleteBefore,
    }),
  ]),
);

const topSessionCount = 10;

export function usageSelection(
  sql: SqlClient.SqlClient,
  reader: HistoryReader,
  visible: Statement.Fragment,
  { from, to, timeZone, ...filters }: Omit<UsageRead, "by">,
) {
  const local = sql`(u.start at time zone ${timeZone}::text)`;

  const branch = sql`coalesce(s.repository,'') || ':' || u.branch`;

  const chosen = chosenSessions(sql, filters);

  const chosenResponses = [
    filters.model !== undefined && sql`u.model is not distinct from ${filters.model}::text`,
    filters.branch !== undefined && sql`${branch} is not distinct from ${filters.branch}::text`,
  ].filter((condition) => condition !== false);

  const firstDay = sql`(c.observed_at at time zone ${timeZone}::text)::date`;
  const defaultRetentionDays = 30;
  const cutoff = sql`${firstDay} - ${defaultRetentionDays}::int`;

  const claudeCoverage = sql`select to_char(max(${cutoff}),'YYYY-MM-DD')
    from claude_collection c
    where c.owner=${reader.owner} and ${from}::date < ${cutoff}
      and exists (
        select 1 from retained_history_sessions s join history_usage u using(owner,session)
        where s.claude_collector=c.machine
          and u.start + make_interval(secs => ${bucketMillis / 1000}) <= c.observed_at
          and ${sql.and([visible, ...chosen, ...chosenResponses])}
      )`;

  return {
    local,
    branch,
    claudeCoverage,
    chosen,
    where: sql.and([
      visible,
      sql`u.start>=(${from}::date - 1)::timestamp at time zone 'UTC'`,
      sql`u.start<(${to}::date + 2)::timestamp at time zone 'UTC'`,
      sql`${local}::date between ${from}::date and ${to}::date`,
      ...chosen,
      ...chosenResponses,
    ]),
  };
}

const usageReport = Effect.fnUntraced(function* (
  reader: HistoryReader,
  visible: Statement.Fragment,
  { from, to, timeZone, by, ...filters }: UsageRead,
) {
  const sql = yield* SqlClient.SqlClient;
  const step = from === to ? "hour" : "day";
  const format = from === to ? 'YYYY-MM-DD"T"HH24:00' : "YYYY-MM-DD";

  const { local, branch, claudeCoverage, chosen, where } = usageSelection(sql, reader, visible, {
    from,
    to,
    timeZone,
    ...filters,
  });

  const fast = sql`u.speed in ('fast','ultrafast')`;

  const groupings = {
    project: sql`s.project`,
    repository: sql`s.repository`,
    branch,
    machine: sql`s.machine`,
    model: sql`u.model`,
    agent: sql`s.tool`,
    day: sql`to_char(${local},'YYYY-MM-DD')`,
    speed: sql`case when ${fast} then 'fast' else 'standard' end`,
    type: sql`null::text`,
  };

  const split = by === "type" || by === "speed";
  const sessionRows = split ? sql`where bucket is null` : sql``;

  const parts =
    by === "type"
      ? sql`,
      sum(u.input_cost) filter (where u.input>0) as input_cost,
      sum(u.read_cost) filter (where u.cache_read>0) as read_cost,
      sum(u.write_cost) filter (where u.cache_write>0) as write_cost,
      sum(u.output_cost) filter (where u.output>0) as output_cost,
      sum(u.read_saving) filter (where u.cache_read>0) as read_saving,
      sum(u.write_saving) filter (where u.cache_write>0) as write_saving,
      sum(u.input) filter (where u.input_cost is null) as input_unpriced,
      sum(u.cache_read) filter (where u.read_cost is null) as read_unpriced,
      sum(u.cache_write) filter (where u.write_cost is null) as write_unpriced,
      sum(u.output) filter (where u.output_cost is null) as output_unpriced`
      : sql``;

  const grouped = sql`select u.session,coalesce(${latestCopy(sql, reader, "s")},u.session) as conversation,
      s.tool as agent,${groupings[by]} as id,
      to_char(date_trunc(${step},${local}),${format}) as bucket,u.cache_reported,
      sum(u.input) as input,sum(u.cache_read) as cache_read,sum(u.cache_write) as cache_write,
      sum(u.output) as output,sum(u.reasoning) as reasoning,
      bool_or(${fast}) as fast,
      ${by === "speed" ? sql`sum(u.cost-u.cost/u.factor) filter (where ${fast})` : sql`null::numeric`} as extra,
      sum(u.cost) as cost,sum(u.saving) as saving,sum(u.unpriced) as unpriced${parts}
    from (${pricedUsage(sql)}) u join retained_history_sessions s using(owner,session)
    where ${where} group by u.cache_reported,${split ? sql`grouping sets ((1,2,3,4),(4,5))` : sql`1,2,3,4,5`}`;

  const rows =
    by === "type"
      ? sql`select session,conversation,agent,bucket,cache_reported,fast,extra,t.*,
      t.price/1000000 as cost,t.saved/1000000 as saving,coalesce(t.unknown,0) as unpriced
    from (${grouped}) g cross join lateral (values
      ('input',g.input,0,0,0,null,g.input_cost,0*g.input_cost,g.input_unpriced),
      ('cacheRead',0,g.cache_read,0,0,null,g.read_cost,g.read_saving,g.read_unpriced),
      ('cacheWrite',0,0,g.cache_write,0,null,g.write_cost,g.write_saving,g.write_unpriced),
      ('output',0,0,0,g.output,g.reasoning,g.output_cost,0*g.output_cost,g.output_unpriced)
    ) as t(id,input,cache_read,cache_write,output,reasoning,price,saved,unknown)
    where t.input+t.cache_read+t.cache_write+t.output>0`
      : grouped;

  const [{ totals, series, topSessions, uncounted, claudeUsageMayBeIncompleteBefore }] =
    yield* sql`with recursive rows as materialized (${rows}),
    totals as (
      select id,agent,
        case when grouping(id)=0 then 'group' when grouping(agent)=0 then 'agent' else 'total' end as level,
        coalesce(bool_or(fast),false) as "hasFast",sum(extra) as "extraForFast",
        count(distinct conversation) as sessions,
        coalesce(sum(input),0) as input,
        coalesce(sum(cache_read),0) as "cacheRead",
        coalesce(sum(cache_write),0) as "cacheWrite",
        case when ${by === "type"} and grouping(id)=0 then null else
          sum(cache_read) filter (where cache_reported) /
          nullif(sum(input+cache_read+cache_write) filter (where cache_reported),0)
        end as "cacheHitRate",
        coalesce(sum(output),0) as output,
        sum(reasoning) as reasoning,
        sum(cost) as cost,sum(saving) as "cacheSaving",coalesce(sum(unpriced),0) as unpriced
      from rows ${sessionRows} group by grouping sets ((id),(agent),())
    ), series as (
      select bucket as start,id,sum(input+cache_read+cache_write+output) as tokens,
        sum(cost) as cost,sum(unpriced) as unpriced
      from rows ${split ? sql`where bucket is not null` : sql``} group by bucket,id
    ), spent as (
      select session,sum(input+cache_read+cache_write+output) as tokens,
        sum(cost) as cost,sum(unpriced) as unpriced
      from rows ${sessionRows} group by session
    ), parents as (
      select s.session,p.session as parent,s.parent is not null as started
      from retained_history_sessions s
      join retained_history_sessions p on p.session=coalesce(s.parent,s.copy_of)
      where s.owner=${reader.owner} and ${readableBy(sql, reader, "p")}
    ), ancestors as (
      select session as spender,session,false as started from spent
      union
      select a.spender,p.parent,a.started or p.started from ancestors a join parents p using(session)
    ), conversations as (
      select a.session,sum(tokens) as tokens,sum(cost) as cost,sum(unpriced) as unpriced,
        case when bool_or(a.started) then json_build_object(
          'sessions',count(*) filter (where a.started),
          'tokens',sum(tokens) filter (where a.started),
          'cost',sum(cost) filter (where a.started)
        ) end as subagents,
        sum(cost) filter (where a.started) as subagents_cost
      from spent join ancestors a on a.spender=spent.session
      where not exists(select 1 from parents p where p.session=a.session)
      group by a.session
    ), ranked as (
      select *,row_number() over (order by cost desc nulls last,tokens desc,session) as by_cost,
        row_number() over (order by tokens desc,session) as by_tokens,
        case when subagents_cost>0
          then row_number() over (order by subagents_cost desc nulls last,session) end as by_subagents
      from conversations
    ), top as (
      select r.*,s.title,s.project,s.machine,s.tool as agent
      from ranked r join retained_history_sessions s on s.owner=${reader.owner} and s.session=r.session
      where least(by_cost,by_tokens,by_subagents)<=${topSessionCount}
    )
    select (select json_agg(totals) from totals) as totals,
      (select coalesce(json_agg(series order by start),'[]') from series) as series,
      (select json_build_object(
        'cost',coalesce(json_agg(top order by by_cost) filter (where by_cost<=${topSessionCount}),'[]'),
        'tokens',coalesce(json_agg(top order by by_tokens) filter (where by_tokens<=${topSessionCount}),'[]'),
        'subagents',coalesce(json_agg(top order by by_subagents) filter (where by_subagents<=${topSessionCount}),'[]')
      ) from top) as "topSessions",
      (${claudeCoverage}) as "claudeUsageMayBeIncompleteBefore",
      (select count(*)::int from retained_history_sessions s
        where ${sql.and([visible, sql`not s.counted`, ...chosen])}) as uncounted`.pipe(
      Effect.flatMap(decodeReport),
    );

  const level = (name: (typeof totals)[number]["level"]) =>
    totals.flatMap(({ level: found, agent, hasFast: _, extraForFast, ...group }) => {
      if (found !== name) {
        return [];
      }

      if (name === "agent") {
        return [{ ...group, id: agent }];
      }

      return [
        by === "speed" && name === "group" && group.id === "fast"
          ? { ...group, extraForFast }
          : group,
      ];
    });

  const whole = yield* wholeCosts(
    reader,
    Object.values(topSessions)
      .flat()
      .map(({ session }) => session),
  );

  const withWholeCost = (sessions: typeof topSessions.cost) =>
    sessions.map((item) => {
      const wholeCost = whole.get(item.session);

      return wholeCost === undefined ? item : { ...item, wholeCost };
    });

  return yield* Schema.decodeUnknownEffect(UsageReport)({
    hasFast: totals.some((row) => row.hasFast),
    total: level("total")[0],
    agents: level("agent"),
    groups: level("group"),
    series,
    topSessions: {
      cost: withWholeCost(topSessions.cost),
      tokens: withWholeCost(topSessions.tokens),
      subagents: withWholeCost(topSessions.subagents ?? []),
    },
    uncounted,
    claudeUsageMayBeIncompleteBefore,
  });
});

export const readUsage = Effect.fnUntraced(function* (reader: HistoryReader, read: UsageRead) {
  const visible = yield* visibleHistory(reader, read.project ? [read.project] : undefined);

  return yield* usageReport(reader, visible, read);
});
