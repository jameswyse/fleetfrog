import { Schema } from "effect";

import { SessionId } from "@fleetfrog/protocol/domain/history";

import type { SqlClient, Statement } from "effect/sql";

import type { ActivityRead, CallGrouping } from "@fleetfrog/protocol/domain/activityReport";

type Sql = SqlClient.SqlClient;
type Period = Pick<ActivityRead, "from" | "to" | "timeZone">;

const mostPeriods = 31;
const mostWithinGroup = 10;

function isPeriod(grouping: CallGrouping | undefined) {
  return grouping === "week" || grouping === "day";
}

export function groupsByPeriod({ by, split }: Pick<ActivityRead, "by" | "split">) {
  return isPeriod(by) || isPeriod(split);
}

export function periodOf(sql: Sql, { from, to, timeZone }: Period) {
  const start = sql`(${from}::date::timestamp at time zone ${timeZone}::text)`;
  const end = sql`((${to}::date+1)::timestamp at time zone ${timeZone}::text)`;

  return {
    start,
    end,
    localTime: (at: Statement.Fragment) => sql`(${at} at time zone ${timeZone}::text)`,
    holds: (at: Statement.Fragment) => sql`(${at}>=${start} and ${at}<${end})`,
    overlaps: sql`(coalesce(s.started_at,'-infinity')<${end}
      and coalesce(s.active_at,'infinity')>=${start})`,
  };
}

export function sessionGroupings(sql: Sql, localTime: Statement.Fragment) {
  return {
    agent: sql`s.tool`,
    project: sql`s.project`,
    machine: sql`s.machine`,
    week: sql`to_char(date_trunc('week',${localTime}),'YYYY-MM-DD')`,
    day: sql`to_char(${localTime},'YYYY-MM-DD')`,
  };
}

export function placeInTime(sql: Sql, session: string, at: Statement.Fragment) {
  return sql`(${at},coalesce(${sql(session)}.fork_seen_at,'-infinity'),${sql(session)}.session)`;
}

export function rankedGroups(
  sql: Sql,
  { by, split, limit }: Pick<ActivityRead, "by" | "split" | "limit">,
  facts: Statement.Fragment,
  counts: Statement.Fragment,
  largestFirst: Statement.Fragment,
) {
  const kept = (grouping: CallGrouping | undefined, most: number) =>
    isPeriod(grouping) ? mostPeriods : most;

  const order = (grouping: CallGrouping | undefined, id: Statement.Fragment) =>
    isPeriod(grouping) ? sql`${id} desc` : sql`${largestFirst},${id}`;

  return sql`with facts as (${facts}),
    counted as (
      select ${split ? sql`2-grouping(first)-grouping(second)` : sql`1-grouping(first)`} as depth,
        first,${split ? sql`second` : sql`null::text as second`},${counts}
      from facts group by grouping sets ((),(first)${split ? sql`,(first,second)` : sql``})
    ), outer_groups as (
      select *,row_number() over (order by ${order(by, sql`first`)}) as place,
        (count(*) over ())::int as siblings
      from counted where depth=1
    ), inner_groups as (
      select c.*,
        row_number() over (partition by c.first order by ${order(split, sql`second`)}) as place,
        (count(*) over (partition by c.first))::int as siblings
      from counted c where depth=2
    )
    select *,1 as place,1 as siblings from counted where depth=0
    union all select * from outer_groups where place<=${kept(by, limit)}
    union all select i.* from inner_groups i
      where i.place<=${kept(split, Math.min(limit, mostWithinGroup))} and exists(
        select 1 from outer_groups o
        where o.first is not distinct from i.first and o.place<=${kept(by, limit)}
      )
    order by depth,place`;
}

export function latestExample(sql: Sql, preferred: Statement.Fragment) {
  return sql`(select json_build_object('session',latest->'f3','from',coalesce((latest->>'f4')::int,0))
    from row_to_json(max(row(coalesce(${preferred},false),at,session,event))
      filter (where at is not null)) as latest
    where latest is not null) as example`;
}

export const groupFields = {
  depth: Schema.Literals([0, 1, 2]),
  first: Schema.NullOr(Schema.String),
  second: Schema.NullOr(Schema.String),
  siblings: Schema.Int,
  example: Schema.NullOr(Schema.Struct({ session: SessionId, from: Schema.Int })),
};

interface Group<Counts> {
  readonly depth: 0 | 1 | 2;
  readonly first: string | null;
  readonly second: string | null;
  readonly siblings: number;
  readonly example: { readonly session: typeof SessionId.Type; readonly from: number } | null;
  readonly counts: Counts;
}

export function nestGroups<Counts>(
  { by, split }: Pick<ActivityRead, "by" | "split">,
  rows: readonly Group<Counts>[],
) {
  const inReadingOrder = <Row>(grouping: CallGrouping | undefined, ranked: readonly Row[]) =>
    isPeriod(grouping) ? ranked.toReversed() : ranked;

  const at = (depth: Group<Counts>["depth"]) => rows.filter((row) => row.depth === depth);
  const within = Map.groupBy(at(2), ({ first }) => first);
  const outer = at(1);
  const left = (kept: readonly Group<Counts>[]) => (kept[0]?.siblings ?? 0) - kept.length;

  return {
    total: at(0).map(({ counts }) => counts),
    groups: inReadingOrder(by, outer).map(({ first, counts, example }) => {
      const inner = within.get(first) ?? [];

      return {
        id: first,
        ...counts,
        example,
        ...(split && {
          parts: inReadingOrder(split, inner).map((group) => ({
            id: group.second,
            ...group.counts,
            example: group.example,
          })),
          more: left(inner),
        }),
      };
    }),
    more: left(outer),
  };
}
