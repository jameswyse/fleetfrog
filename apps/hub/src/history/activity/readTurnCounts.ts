import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { TurnsReport } from "@fleetfrog/protocol/domain/activityReport";
import { Count } from "@fleetfrog/protocol/domain/count";

import { latestCopy } from "../copies/conversationCopies.ts";
import { chosenSessions, readableBy, visibleHistory } from "../visibleHistory.ts";
import {
  groupFields,
  groupsByPeriod,
  latestExample,
  nestGroups,
  periodOf,
  placeInTime,
  rankedGroups,
  sessionGroupings,
} from "./activityGroups.ts";

import type { Statement } from "effect/sql";

import type { TurnsRead } from "@fleetfrog/protocol/domain/activityReport";

import type { HistoryReader } from "../visibleHistory.ts";

const decodeGroups = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      ...groupFields,
      turns: Count,
      finished: Count,
      interrupted: Count,
      failed: Count,
      compactions: Count,
      automatic: Count,
      requested: Count,
      conversations: Count,
      compacted: Count,
      nextFinished: Count,
      nextInterrupted: Count,
      nextFailed: Count,
      nextNone: Count,
    }),
  ),
);

const recordsCompactions = ["claude-code", "codex"];

export const readTurnCounts = Effect.fnUntraced(function* (reader: HistoryReader, read: TurnsRead) {
  const sql = yield* SqlClient.SqlClient;
  const { by, split } = read;
  const visible = yield* visibleHistory(reader, read.project ? [read.project] : undefined);
  const period = periodOf(sql, read);
  const chosen = chosenSessions(sql, read);
  const conversation = sql`coalesce(${latestCopy(sql, reader, "s")},s.session)`;

  const placed = (localTime: Statement.Fragment) => {
    const groupings = sessionGroupings(sql, localTime);

    return sql`${groupings[by]} as first,${split ? groupings[split] : sql`null`} as second`;
  };

  const happenedAt = (row: string, session: string) =>
    sql`coalesce(${sql(row)}.at,${sql(row)}.until,${sql(session)}.started_at)`;

  const at = happenedAt("a", "s");

  const isCopy = (kind: "turn" | "compaction", sameEvent: Statement.Fragment) =>
    sql`exists(
      select 1 from history_activity o join retained_history_sessions p using(owner,session)
      where o.owner=a.owner and o.source='log' and o.kind=${kind} and ${sameEvent}
        and o.session<>a.session and o.reader>0 and p.tool=s.tool and ${readableBy(sql, reader, "p")}
        and ${placeInTime(sql, "p", happenedAt("o", "p"))}<${placeInTime(sql, "s", at)}
    )`;

  const recorded = (kind: "turn" | "compaction") =>
    sql.and([
      sql`a.owner=${reader.owner} and a.source='log' and a.kind=${kind} and a.reader>0`,
      period.holds(at),
      period.overlaps,
      visible,
      ...chosen,
      sql`not ${isCopy(kind, sql`o.key=a.key and o.at=a.at`)}`,
      sql`not ${isCopy(kind, sql`o.key=case when s.tool='codex' then a.key end`)}`,
    ]);

  const worked = sql`e.owner=c.owner and e.session=c.session and e.kind in ('assistant','call')`;

  const carriedOn = sql`e.owner=c.owner and e.session=c.session and e.ordinal>c.event
    and (e.prompt or e.kind in ('assistant','call'))`;

  const outcomeAfterCompaction = sql`case when c.event is null then 'unknown' else coalesce(
    (select case when exists(
        select 1 from history_events e where ${carriedOn} and e.ordinal<t.event
      ) then 'unknown' else coalesce(t.outcome,'unknown') end
      from (
        select n.event,n.until as ended,n.details->>'outcome' as outcome,
          coalesce(lead(n.event) over (order by n.event),p.events) as until
        from history_activity n where n.owner=c.owner and n.session=c.session and n.source='log'
          and n.kind='turn' and n.reader>0 and n.event is not null
      ) t
      where t.until>c.event and coalesce(t.ended>=c.at,true) and (
        exists(
          select 1 from history_events e
          where ${worked} and e.ordinal>greatest(c.event,t.event) and e.ordinal<t.until
        )
        or (t.outcome in ('interrupted','failed') and (t.event>c.event or t.ended>=c.at))
      )
      order by t.event limit 1),
    case when exists(select 1 from history_events e where ${carriedOn})
      then 'unknown' else 'none' end
  ) end`;

  const nextOutcome = sql`(
    select next.outcome
    from history_activity c join retained_history_sessions p using(owner,session)
      cross join lateral (select ${outcomeAfterCompaction} as outcome) next
    where c.owner=a.owner and c.source='log' and c.kind='compaction' and c.key=a.key and c.reader>0
      and (c.session=a.session or (p.tool=s.tool and (s.tool='codex' or c.at=a.at)
        and ${readableBy(sql, reader, "p")}))
    order by array_position(array['unknown','none'],next.outcome) nulls first,
      ${placeInTime(sql, "p", happenedAt("c", "p"))} limit 1
  )`;

  const facts = sql`select 'turn' as kind,${placed(period.localTime(at))},
      a.details->>'outcome' as outcome,null as trigger,null::uuid as conversation,
      ${at} as at,a.session,a.event
    from history_activity a join retained_history_sessions s using(owner,session)
    where ${recorded("turn")}
    union all
    select 'compaction',${placed(period.localTime(at))},
      ${nextOutcome},a.details->>'trigger',${conversation},${at},a.session,a.event
    from history_activity a join retained_history_sessions s using(owner,session)
    where ${recorded("compaction")}
    union all
    select 'conversation',${placed(sql`days.day`)},null,null,${conversation},
      coalesce(s.started_at,'-infinity'),s.session,null
    from retained_history_sessions s cross join lateral ${
      groupsByPeriod(read) ? period.daysOverlapped : sql`(values(null::timestamp))`
    } as days(day)
    where s.has_activity and s.tool=any(${recordsCompactions}::text[])
      and ${sql.and([visible, period.overlaps, ...chosen])}`;

  const count = (name: string, matches: Statement.Fragment) =>
    sql`(count(*) filter (where ${matches}))::int as ${sql(name)}`;

  const groups = yield* rankedGroups(
    sql,
    read,
    facts,
    sql.csv([
      count("turns", sql`kind='turn'`),
      count("finished", sql`kind='turn' and outcome='finished'`),
      count("interrupted", sql`kind='turn' and outcome='interrupted'`),
      count("failed", sql`kind='turn' and outcome='failed'`),
      count("compactions", sql`kind='compaction'`),
      count("automatic", sql`trigger='automatic'`),
      count("requested", sql`trigger='requested'`),
      sql`count(distinct conversation)::int as conversations`,
      sql`(count(distinct conversation) filter (where kind='compaction'))::int as compacted`,
      count("nextFinished", sql`kind='compaction' and outcome='finished'`),
      count("nextInterrupted", sql`kind='compaction' and outcome='interrupted'`),
      count("nextFailed", sql`kind='compaction' and outcome='failed'`),
      count("nextNone", sql`kind='compaction' and outcome='none'`),
      latestExample(sql, sql`kind='turn'`),
    ]),
    sql`turns desc,compactions desc`,
    sql.and([visible, period.overlaps, sql`not s.has_activity`, ...chosen]),
  ).pipe(Effect.flatMap(decodeGroups));

  const report = nestGroups(
    read,
    groups.map((group) => {
      const { turns, finished, interrupted, failed, compactions } = group;
      const { nextFinished, nextInterrupted, nextFailed, nextNone } = group;

      return {
        ...group,
        counts: {
          turns,
          finished,
          interrupted,
          failed,
          unknown: turns - finished - interrupted - failed,
          compactions:
            group.conversations === 0
              ? null
              : {
                  count: compactions,
                  automatic: group.automatic,
                  requested: group.requested,
                  conversations: group.conversations,
                  compacted: group.compacted,
                  next: {
                    finished: nextFinished,
                    interrupted: nextInterrupted,
                    failed: nextFailed,
                    unknown: compactions - nextFinished - nextInterrupted - nextFailed - nextNone,
                    none: nextNone,
                  },
                },
        },
      };
    }),
  );

  return yield* Schema.decodeUnknownEffect(TurnsReport)({
    count: "turns",
    ...report,
  });
});
