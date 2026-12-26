import { Schema } from "effect";

import { ActivityExample } from "@fleetfrog/protocol/domain/activityReport";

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
  const localTime = (at: Statement.Fragment) => sql`(${at} at time zone ${timeZone}::text)`;
  const started = sql`coalesce(${localTime(sql`s.started_at`)}::date,'-infinity')`;
  const active = sql`coalesce(${localTime(sql`s.active_at`)}::date,'infinity')`;

  return {
    localTime,
    holds: (at: Statement.Fragment) =>
      sql`(${localTime(at)}::date between ${from}::date and ${to}::date)`,
    overlaps: sql`(${started}<=${to}::date and ${active}>=${from}::date)`,
    daysOverlapped: sql`generate_series(greatest(${started},${from}::date),
      least(${active},${to}::date),interval '1 day')`,
  };
}

export function periodGroupings(sql: Sql, localTime: Statement.Fragment) {
  return {
    week: sql`to_char(date_trunc('week',${localTime}),'YYYY-MM-DD')`,
    day: sql`to_char(${localTime},'YYYY-MM-DD')`,
  };
}

export function placeInTime(sql: Sql, session: string, at: Statement.Fragment) {
  return sql`${at},coalesce(${sql(session)}.fork_seen_at,'-infinity'),${sql(session)}.session`;
}

export function isFirstCopy(sql: Sql, identity: Statement.Fragment, place: Statement.Fragment) {
  return sql`row_number() over (partition by ${identity} order by ${place})=1`;
}

export function rankedGroups(
  sql: Sql,
  { by, split, limit }: Pick<ActivityRead, "by" | "split" | "limit">,
  facts: Statement.Fragment,
  counts: Statement.Fragment,
  largestFirst: Statement.Fragment,
  uncountedSessions: Statement.Fragment,
) {
  const kept = (grouping: CallGrouping | undefined, most: number) =>
    isPeriod(grouping) ? mostPeriods : most;

  const order = (grouping: CallGrouping | undefined, id: Statement.Fragment) =>
    isPeriod(grouping) ? sql`${id} desc` : sql`${largestFirst},${id}`;

  const levels: (readonly CallGrouping[])[] = split ? [[], [by], [by, split]] : [[], [by]];
  const byProgram = levels.filter((level) => level.includes("program"));
  const byWholeCall = levels.filter((level) => !level.includes("program"));

  const counted = (counting: readonly (readonly CallGrouping[])[]) => {
    const deepest = Math.max(...counting.map((level) => level.length));
    const program = by === "program" ? sql`first` : sql`second`;

    const ids = [by, split].slice(0, deepest).map((grouping, place) => {
      const id = place === 0 ? sql`first` : sql`second`;

      return grouping === "program" ? sql`ran.program` : id;
    });

    const grouped = ids.map((id) => sql`-grouping(${id})`);
    const sets = counting.map((level) => sql`(${sql.csv(ids.slice(0, level.length))})`);

    return sql`select ${deepest}::int${sql.join("", false)(grouped)} as depth,
        ${ids[0] ?? sql`null::text`} as first,${ids[1] ?? sql`null::text`} as second,${counts},
        (select count(*)::int from retained_history_sessions s where ${uncountedSessions}) as uncounted
      from facts ${counting === byProgram ? sql`cross join lateral unnest(${program}) as ran(program)` : sql``}
      group by grouping sets (${sql.csv(sets)})`;
  };

  return sql`with facts as (${facts}),
    counted as (
      ${counted(byWholeCall)} ${byProgram.length > 0 ? sql`union all ${counted(byProgram)}` : sql``}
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

export function rankedExample(sql: Sql, rank: Statement.Fragment) {
  return sql`(select json_build_object('session',latest->'f3','from',coalesce((latest->>'f4')::int,0),
      'numbering',latest->'f5')
    from row_to_json(max(row(${rank},at,session,event,numbering))
      filter (where ${rank} is not null)) as latest
    where latest is not null)`;
}

export function latestExample(sql: Sql, preferred: Statement.Fragment) {
  const rank = sql`case when at is not null then coalesce(${preferred},false) end`;

  return sql`${rankedExample(sql, rank)} as example`;
}

export const groupFields = {
  depth: Schema.Literals([0, 1, 2]),
  first: Schema.NullOr(Schema.String),
  second: Schema.NullOr(Schema.String),
  siblings: Schema.Int,
  uncounted: Schema.Int,
  example: Schema.NullOr(ActivityExample),
};

interface Group<Counts> {
  readonly depth: 0 | 1 | 2;
  readonly first: string | null;
  readonly second: string | null;
  readonly siblings: number;
  readonly uncounted: number;
  readonly example: ActivityExample | null;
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
  const total = rows.find(({ depth }) => depth === 0);
  const outer = at(1);
  const left = (kept: readonly Group<Counts>[]) => (kept[0]?.siblings ?? 0) - kept.length;

  return {
    total: total?.counts,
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
    uncounted: total?.uncounted,
  };
}
