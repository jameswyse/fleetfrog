import { randomUUID } from "node:crypto";

import { DateTime, Deferred, Effect, Fiber, Predicate } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { overlapWrites, TestDatabase } from "../../persistence/testDatabase.ts";
import { makeInsightRefresh, readStoredInsights } from "./storedInsights.ts";

const owner = UserId.make(randomUUID());

const caller = CurrentCaller.of({
  _tag: "Owner",
  role: "user",
  owner,
  projects: Effect.succeed("all"),
  history: Effect.succeed("all"),
  write: Effect.void,
});

const setup = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`insert into users(id,email,display_name,role,created_at)
        values (${owner},'owner@example.test','Owner','admin',now())`;
  yield* sql`insert into history_sessions(owner,session,events,target)
        values (${owner},${randomUUID()},1,1)`;
  const day = DateTime.formatIsoDateUtc(yield* DateTime.now);

  return { preset: "today", timeZone: "UTC", from: day, to: day } as const;
});

test(
  "a first refresh during a purge excludes the deleted session",
  liveEffect(() =>
    Effect.gen(function* () {
      const input = yield* setup;
      const sql = yield* SqlClient.SqlClient;

      const refresh = yield* makeInsightRefresh(() =>
        sql`select 1 from history_sessions where not purged`.pipe(
          Effect.map((rows) => rows.length),
        ),
      );

      const [, count] = yield* overlapWrites(
        sql`update history_sessions set purged=true, events=0, target=0`,
        refresh(input, "tools", Effect.die("unexpected live read")),
      );

      assert.equal(count, 0);
      assert.deepEqual(yield* sql`select report from insight_reports`, [{ report: '{"tools":0}' }]);
    }).pipe(Effect.provideService(CurrentCaller, caller), Effect.provide(TestDatabase)),
  ),
);

test(
  "two concurrent readers share one refresh",
  liveEffect(() =>
    Effect.gen(function* () {
      const input = yield* setup;
      const sql = yield* SqlClient.SqlClient;
      const started = yield* Deferred.make<void>();
      const finish = yield* Deferred.make<void>();
      let runs = 0;

      const refresh = yield* makeInsightRefresh(() =>
        Effect.gen(function* () {
          runs++;
          yield* Deferred.succeed(started, undefined);
          yield* Deferred.await(finish);

          return runs;
        }),
      );

      const read = refresh(input, "tools", Effect.die("unexpected live read"));
      const first = yield* Effect.forkScoped(read);
      yield* Deferred.await(started);
      const [entry] = yield* sql`select xmin::text as written from insight_reports`;
      assert(entry && Predicate.isString(entry.written));
      const second = yield* Effect.forkScoped(read);
      yield* sql`select 1 from insight_reports where xmin::text <>${entry.written}`.pipe(
        Effect.repeat({ while: (rows) => rows.length === 0 }),
      );
      yield* Deferred.succeed(finish, undefined);
      assert.equal(yield* Fiber.join(first), 1);
      assert.equal(yield* Fiber.join(second), 1);
      assert.equal(runs, 1);
    }).pipe(Effect.provideService(CurrentCaller, caller), Effect.provide(TestDatabase)),
  ),
);

test(
  "a saved read waits for a purge to commit",
  liveEffect(() =>
    Effect.gen(function* () {
      const input = yield* setup;
      const sql = yield* SqlClient.SqlClient;
      const refresh = yield* makeInsightRefresh(() => Effect.succeed([]));
      yield* refresh(input, "skills", Effect.die("unexpected live read"));

      const saved = sql.withTransaction(readStoredInsights(input, "skills"));
      assert.deepEqual(yield* saved, { skills: [] });

      const [, result] = yield* overlapWrites(
        sql`update history_sessions set purged=true,project=null,events=0,target=0`,
        saved,
      );

      assert.deepEqual(result, {});
    }).pipe(Effect.provideService(CurrentCaller, caller), Effect.provide(TestDatabase)),
  ),
);

test(
  "account removal takes precedence over a first refresh",
  liveEffect(() =>
    Effect.gen(function* () {
      const input = yield* setup;
      const sql = yield* SqlClient.SqlClient;
      const refresh = yield* makeInsightRefresh(() => Effect.succeed([]));

      const [, failure] = yield* overlapWrites(
        sql`select id from users where id=${owner} for update`,
        Effect.flip(refresh(input, "skills", Effect.die("unexpected live read"))),
        sql`delete from users where id=${owner}`,
      );

      assert.equal(failure._tag, "Denied");
      assert.deepEqual(yield* sql`select 1 from users`, []);
    }).pipe(Effect.provideService(CurrentCaller, caller), Effect.provide(TestDatabase)),
  ),
);

test(
  "a second invalidation also discards the calculation that was in flight",
  liveEffect(() =>
    Effect.gen(function* () {
      const input = yield* setup;
      const sql = yield* SqlClient.SqlClient;

      const gates = yield* Effect.forEach([1, 2], () =>
        Effect.all({ started: Deferred.make<void>(), finish: Deferred.make<void>() }),
      );

      let runs = 0;

      const refresh = yield* makeInsightRefresh(() =>
        Effect.gen(function* () {
          const gate = gates[runs++];
          const rows = yield* sql`select 1 from history_sessions where not purged`;

          if (gate) {
            yield* Deferred.succeed(gate.started, undefined);
            yield* Deferred.await(gate.finish);
          }

          return rows.length;
        }),
      );

      const read = yield* Effect.forkScoped(
        refresh(input, "tools", Effect.die("unexpected live read")),
      );

      for (const [i, gate] of gates.entries()) {
        yield* Deferred.await(gate.started);
        yield* i === 0
          ? sql`update history_sessions set project='orchard'`
          : sql`update history_sessions set purged=true,project=null,events=0,target=0`;
        yield* Deferred.succeed(gate.finish, undefined);
      }

      assert.equal(yield* Fiber.join(read), 0);
      assert.deepEqual(yield* sql`select report from insight_reports`, [{ report: '{"tools":0}' }]);
    }).pipe(Effect.provideService(CurrentCaller, caller), Effect.provide(TestDatabase)),
  ),
);
