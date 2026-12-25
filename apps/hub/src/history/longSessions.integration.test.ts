import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { common, header, line, setup } from "./testHistory.ts";

const longSession = Effect.gen(function* () {
  const hub = yield* setup;

  yield* hub.history.append(hub.machineId, {
    ...hub.key,
    position: hub.position,
    target: 2,
    pieces: [header, line({ ...common, kind: "user", body: "Prune the pear trees" })],
  });

  const change = <A, E>(effect: (sql: SqlClient.SqlClient) => Effect.Effect<A, E>) =>
    SqlClient.SqlClient.use(effect).pipe(Effect.provide(hub.database));

  return {
    ...hub,
    change,
    addTools: (calls: number, results: number, callOf: "same" | "own") =>
      change((sql) =>
        Effect.gen(function* () {
          yield* sql`insert into history_events(owner,session,ordinal,kind,body,prompt,details)
            select h.owner,h.session,n+1,event.kind,'x',false,json_build_object(
              'at','2026-01-01T00:00:00Z','model',null,'turn',null,'name','Bash',
              'call',case when ${callOf}='same' then 'one' else event.kind||n end)::text
            from history_sessions h cross join generate_series(1,${calls + results}::integer) n
            cross join lateral (
              select case when n<=${calls}::integer then 'call' else 'result' end as kind
            ) event`;
          yield* sql`update history_sessions
            set calls_prepared_from=null,events=2+${calls + results}::integer,target=2+${calls + results}::integer`;
        }),
      ),
  };
});

test(
  "a session with thousands of results that belong to no call is described promptly",
  liveEffect(() =>
    Effect.gen(function* () {
      const { addTools, describer, change } = yield* longSession;
      yield* addTools(3000, 3000, "own");

      yield* describer.describeUnread;

      assert.match(yield* change((sql) => sql`select title,read_events from history_sessions`), [
        { title: "Prune the pear trees", read_events: 6002 },
      ]);
    }),
  ),
);

test(
  "a session with thousands of calls that share an ID is prepared promptly",
  liveEffect(() =>
    Effect.gen(function* () {
      const { addTools, callPreparer, change } = yield* longSession;
      yield* addTools(40_000, 0, "same");

      yield* callPreparer.prepareStale;

      assert.match(
        yield* change((sql) => sql`select count(*)::integer as calls from history_tool_calls`),
        [{ calls: 40_000 }],
      );
    }),
  ),
);

test(
  "a session whose first prompt is enormous is still described",
  liveEffect(() =>
    Effect.gen(function* () {
      const { change, describer } = yield* longSession;

      yield* change(
        (sql) => sql`update history_events
          set body='<t3_code_instructions>'||repeat('a',17000000) where kind='user'`,
      );

      yield* describer.describeUnread;

      assert.match(yield* change((sql) => sql`select read_events from history_sessions`), [
        { read_events: 2 },
      ]);
    }),
  ),
);
