import { Effect, Schema, Struct } from "effect";
import { SqlClient } from "effect/sql";

import { CallsReport } from "@fleetfrog/protocol/domain/activityReport";
import { Count } from "@fleetfrog/protocol/domain/count";

import { chosenSessions, readableBy, visibleHistory } from "../visibleHistory.ts";
import {
  groupFields,
  latestExample,
  nestGroups,
  periodOf,
  placeInTime,
  rankedGroups,
  sessionGroupings,
} from "./activityGroups.ts";

import type { CallsRead } from "@fleetfrog/protocol/domain/activityReport";

import type { HistoryReader } from "../visibleHistory.ts";

const counts = {
  calls: Count,
  failed: Count,
  timedOut: Count,
  denied: Count,
  cancelled: Count,
  unknown: Count,
  repeated: Count,
};

const decodeGroups = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ ...groupFields, ...counts })),
);

const decodeUncounted = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ uncounted: Count })]),
);

export const readCallCounts = Effect.fnUntraced(function* (reader: HistoryReader, read: CallsRead) {
  const sql = yield* SqlClient.SqlClient;
  const { by, split, order, tool, program, model } = read;
  const visible = yield* visibleHistory(reader, read.project ? [read.project] : undefined);
  const period = periodOf(sql, read);

  const groupings = {
    ...sessionGroupings(sql, period.localTime(sql`c.at`)),
    tool: sql`c.tool`,
    program: sql`c.program`,
    model: sql`c.model`,
  };

  const outcomes = {
    calls: sql`true`,
    failed: sql`outcome='failed'`,
    timedOut: sql`outcome='timed-out'`,
    denied: sql`outcome='denied'`,
    cancelled: sql`outcome='cancelled'`,
    unknown: sql`outcome is null`,
    repeated: sql`repeated`,
  };

  const chosen = chosenSessions(sql, read);

  const calls = sql`select ${groupings[by]} as first,${split ? groupings[split] : sql`null`} as second,
      c.outcome,c.repeated,c.at,c.session,c.ordinal as event
    from history_tool_calls c join retained_history_sessions s using(owner,session)
    where ${sql.and([
      sql`c.owner=${reader.owner}`,
      period.holds(sql`c.at`),
      period.overlaps,
      visible,
      sql`s.calls_prepared`,
      ...chosen,
      ...(by === "program" || split === "program" ? [sql`c.program is not null`] : []),
      ...(tool === undefined ? [] : [sql`c.tool=${tool}`]),
      ...(program === undefined ? [] : [sql`c.program=${program}`]),
      ...(model === undefined ? [] : [sql`c.model is not distinct from ${model}::text`]),
      sql`not exists(
        select 1 from history_tool_calls o join retained_history_sessions p using(owner,session)
        where o.owner=c.owner and o.identity=c.identity and o.session<>c.session
          and p.calls_prepared and ${readableBy(sql, reader, "p")}
          and ${placeInTime(sql, "p", sql`o.at`)}<${placeInTime(sql, "s", sql`c.at`)}
      )`,
    ])}`;

  const columns = Object.entries(outcomes).map(
    ([name, matches]) => sql`(count(*) filter (where ${matches}))::int as ${sql(name)}`,
  );

  const groups = yield* rankedGroups(
    sql,
    read,
    calls,
    sql.csv([...columns, latestExample(sql, outcomes[order])]),
    sql`${sql(order)} desc,calls desc`,
  ).pipe(Effect.flatMap(decodeGroups));

  const [{ uncounted }] = yield* sql`select count(*)::int as uncounted
    from retained_history_sessions s
    where ${sql.and([visible, period.overlaps, sql`not s.calls_prepared`, ...chosen])}`.pipe(
    Effect.flatMap(decodeUncounted),
  );

  const {
    total: [total],
    ...nested
  } = nestGroups(
    read,
    groups.map((group) => {
      const counted = Struct.pick(group, Struct.keys(counts));
      const known = counted.calls - counted.unknown;

      return {
        ...group,
        counts: {
          ...counted,
          failureRate:
            known === 0 ? null : Number(((counted.failed + counted.timedOut) / known).toFixed(4)),
        },
      };
    }),
  );

  return yield* Schema.decodeUnknownEffect(CallsReport)({
    count: "calls",
    total,
    ...nested,
    uncounted,
  });
});
