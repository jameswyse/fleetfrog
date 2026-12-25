import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { TurnsReport } from "@fleetfrog/protocol/domain/activityReport";
import { Count } from "@fleetfrog/protocol/domain/count";
import { HistoryTool } from "@fleetfrog/protocol/domain/history";

import { latestCopy } from "../copies/conversationCopies.ts";
import { chosenSessions, readableBy, visibleHistory } from "../visibleHistory.ts";
import { activityFormats } from "./activityFormats.ts";
import {
  groupFields,
  groupsByPeriod,
  isFirstCopy,
  latestExample,
  nestGroups,
  periodOf,
  placeInTime,
  rankedGroups,
  periodGroupings,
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

const compactingAgents = HistoryTool.literals.filter(
  (agent) => activityFormats[agent].recordsCompactions,
);

export const readTurnCounts = Effect.fnUntraced(function* (reader: HistoryReader, read: TurnsRead) {
  const sql = yield* SqlClient.SqlClient;
  const { by, split } = read;
  const visible = yield* visibleHistory(reader, read.project ? [read.project] : undefined);
  const period = periodOf(sql, read);
  const chosen = chosenSessions(sql, read);
  const conversation = sql`coalesce(${latestCopy(sql, reader, "s")},s.session)`;

  const placed = (localTime: Statement.Fragment) => {
    const groupings = {
      ...periodGroupings(sql, localTime),
      agent: sql`s.tool`,
      project: sql`s.project`,
      machine: sql`s.machine`,
    };

    return sql`${groupings[by]} as first,${split ? groupings[split] : sql`null`} as second`;
  };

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

  const everyCopy = (kind: "turn" | "compaction", outcome: Statement.Fragment) => {
    const sameEvent = sql`tool,case when tool='codex' or kind='turn' then key end,
      case when tool<>'codex' then happened end`;

    const place = placeInTime(sql, "copies", sql`happened`);

    return sql`(
      with copies as materialized (
        select c.*,p.tool,p.fork_seen_at,coalesce(c.at,c.until,p.started_at) as happened,
          ${outcome} as outcome
        from history_activity c join retained_history_sessions p using(owner,session)
        where c.source='log' and c.kind=${kind} and c.reader>0 and ${readableBy(sql, reader, "p")}
      )
      select kind,owner,session,event,happened,details->>'trigger' as trigger,
        ${isFirstCopy(sql, sameEvent, place)} as original,
        first_value(outcome) over (partition by ${sameEvent}
          order by array_position(array['unknown','none'],outcome) nulls first,${place}) as outcome
      from copies
    )`;
  };

  const originals = (
    kind: "turn" | "compaction",
    outcome: Statement.Fragment,
    counted: Statement.Fragment,
  ) =>
    sql`select a.kind,${placed(period.localTime(sql`a.happened`))},a.outcome,a.trigger,
        ${counted} as conversation,a.happened as at,a.session,a.event,s.numbering
      from ${everyCopy(kind, outcome)} a join retained_history_sessions s using(owner,session)
      where ${sql.and([
        sql`a.original`,
        period.holds(sql`a.happened`),
        period.overlaps,
        visible,
        ...chosen,
      ])}`;

  const facts = sql`${originals("turn", sql`c.details->>'outcome'`, sql`null::uuid`)}
    union all ${originals("compaction", outcomeAfterCompaction, conversation)}
    union all
    select 'conversation',${placed(sql`days.day`)},null,null,${conversation},
      coalesce(s.started_at,'-infinity'),s.session,null,s.numbering
    from retained_history_sessions s cross join lateral ${
      groupsByPeriod(read) ? period.daysOverlapped : sql`(values(null::timestamp))`
    } as days(day)
    where s.has_activity and s.tool=any(${compactingAgents}::text[])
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
