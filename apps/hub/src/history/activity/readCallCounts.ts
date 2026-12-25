import { Effect, Schema, Struct } from "effect";
import { SqlClient } from "effect/sql";

import { CallsReport } from "@fleetfrog/protocol/domain/activityReport";
import { Count } from "@fleetfrog/protocol/domain/count";

import {
  groupFields,
  latestExample,
  nestGroups,
  rankedGroups,
  periodGroupings,
} from "./activityGroups.ts";
import { chosenCalls, ranPrograms } from "./chosenCalls.ts";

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

export const readCallCounts = Effect.fnUntraced(function* (reader: HistoryReader, read: CallsRead) {
  const sql = yield* SqlClient.SqlClient;
  const { by, split, order } = read;
  const onlyFailures = by === "reason" || split === "reason";

  const { from, areChosen, localTime, uncounted } = yield* chosenCalls(
    reader,
    read,
    onlyFailures ? sql`c.outcome<>'ok'` : sql`true`,
  );

  const groupings = {
    ...periodGroupings(sql, localTime(sql`c.at`)),
    agent: sql`c.agent`,
    project: sql`c.project`,
    machine: sql`c.machine`,
    tool: sql`c.tool`,
    program: ranPrograms(sql, read.program),
    model: sql`c.model`,
    reason: sql`c.reason`,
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

  const calls = sql`select ${groupings[by]} as first,${split ? groupings[split] : sql`null`} as second,
      c.outcome,c.repeated,c.at,c.session,c.ordinal as event,c.numbering
    from ${from} where ${areChosen}`;

  const columns = Object.entries(outcomes).map(
    ([name, matches]) => sql`(count(*) filter (where ${matches}))::int as ${sql(name)}`,
  );

  const groups = yield* rankedGroups(
    sql,
    read,
    calls,
    sql.csv([...columns, latestExample(sql, outcomes[order])]),
    sql`${sql(order)} desc,calls desc`,
    uncounted,
  ).pipe(Effect.flatMap(decodeGroups));

  const report = nestGroups(
    read,
    groups.map((group) => {
      const counted = Struct.pick(group, Struct.keys(counts));
      const known = counted.calls - counted.unknown;

      return {
        ...group,
        counts: {
          ...counted,
          failureRate:
            known === 0 || onlyFailures
              ? null
              : Number(((counted.failed + counted.timedOut) / known).toFixed(4)),
        },
      };
    }),
  );

  return yield* Schema.decodeUnknownEffect(CallsReport)({
    count: "calls",
    ...report,
  });
});
