import { randomUUID } from "node:crypto";

import { Clock, DateTime, Deferred, Effect, Fiber, Predicate } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { overlapWrites, TestDatabase } from "../../persistence/testDatabase.ts";
import {
  keepPreparingInsights,
  makeInsightRefresh,
  prepareInsights,
  readStoredInsights,
} from "./storedInsights.ts";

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

      const { read: refresh } = yield* makeInsightRefresh(() =>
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

      const { read: refresh } = yield* makeInsightRefresh(() =>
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
      const { read: refresh } = yield* makeInsightRefresh(() => Effect.succeed([]));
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
      const { read: refresh } = yield* makeInsightRefresh(() => Effect.succeed([]));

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

      const { read: refresh } = yield* makeInsightRefresh(() =>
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

test(
  "preparation uses local dates, leaves visits alone and skips unused reports",
  liveEffect(() =>
    Effect.gen(function* () {
      yield* setup;
      const sql = yield* SqlClient.SqlClient;

      const visits =
        yield* sql`insert into insight_reports(owner,zone,preset,part,day,version,last_opened)
        values (${owner},'Pacific/Kiritimati','week','tools',current_date-2,'old',now()-interval '2 days'),
          (${owner},'Pacific/Pago_Pago','week','tools',current_date-2,'old',now()-interval '1 day'),
          (${owner},'UTC','week','tools',current_date-8,'old',now()-interval '8 days')
        returning zone,last_opened::text`;

      const seen: string[] = [];

      const report = yield* makeInsightRefresh((reader, input) =>
        Effect.sync(() => {
          assert.deepEqual(reader, { owner, projects: "all" });
          seen.push(input.timeZone);

          return input;
        }),
      );

      const parts = {
        overview: report,
        tools: report,
        turns: report,
        skills: report,
        filters: report,
      };

      yield* prepareInsights(parts);
      yield* prepareInsights(parts);
      assert.deepEqual(seen, ["Pacific/Pago_Pago", "Pacific/Kiritimati"]);
      assert.deepEqual(
        yield* sql`select zone,last_opened::text from insight_reports order by zone`,
        visits.toSorted((a, b) => String(a.zone).localeCompare(String(b.zone))),
      );
      assert.deepEqual(
        yield* sql`select zone from insight_reports
        where day=(now() at time zone zone)::date and report::json->'tools'->>'to'=day::text
          and report::json->'tools'->>'from'=(day-6)::text order by zone`,
        [{ zone: "Pacific/Kiritimati" }, { zone: "Pacific/Pago_Pago" }],
      );
      yield* sql`update insight_reports set version='previous' where zone='Pacific/Kiritimati'`;
      yield* prepareInsights(parts, "rollover");
      assert.equal(seen.length, 3);
      yield* prepareInsights(parts, "startup");
      assert.equal(seen.length, 5);
      yield* sql`update insight_reports set day=day-1 where zone='Pacific/Kiritimati'`;
      yield* prepareInsights(parts);
      assert.deepEqual(seen.slice(5), ["Pacific/Kiritimati"]);
      yield* sql`delete from users where id=${owner}`;
      yield* prepareInsights(parts, "startup");
      assert.equal(seen.length, 6);
    }).pipe(Effect.provide(TestDatabase)),
  ),
);

test(
  "a page keeps a compatible report while joining the startup refresh and still checks access",
  liveEffect(() =>
    Effect.gen(function* () {
      const input = yield* setup;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`insert into insight_reports(owner,zone,preset,part,day,version,report,last_opened)
        values (${owner},'UTC','today','skills',${input.to},'skills:2','{"skills":[]}',now()-interval '1 day')`;
      const started = yield* Deferred.make<void>();
      const finish = yield* Deferred.make<void>();
      let runs = 0;

      const report = yield* makeInsightRefresh(() =>
        Effect.gen(function* () {
          runs++;
          yield* Deferred.succeed(started, undefined);
          yield* Deferred.await(finish);

          return [];
        }),
      );

      const parts = {
        overview: report,
        tools: report,
        turns: report,
        skills: report,
        filters: report,
      };

      const preparing = yield* Effect.forkScoped(prepareInsights(parts, "startup"));
      yield* Deferred.await(started);
      const saved = sql.withTransaction(readStoredInsights(input, "skills"));
      const duringStartup = yield* saved;

      const read = yield* Effect.forkScoped(
        report.read(input, "skills", Effect.die("unexpected live read")),
      );

      yield* sql`select 1 from insight_reports where last_opened>now()-interval '1 hour'`.pipe(
        Effect.repeat({ while: (rows) => rows.length === 0 }),
      );
      const duringVisit = yield* saved;
      yield* Deferred.succeed(finish, undefined);
      assert.deepEqual(yield* Fiber.join(read), []);
      yield* Fiber.join(preparing);
      assert.equal(runs, 1);
      assert.deepEqual(duringStartup, { skills: [] });
      assert.deepEqual(duringVisit, { skills: [] });
      assert.deepEqual(yield* saved, { skills: [] });
      assert.deepEqual(
        yield* saved.pipe(
          Effect.provideService(CurrentCaller, {
            ...caller,
            history: Effect.succeed(["orchard"] as const),
          }),
        ),
        {},
      );
    }).pipe(Effect.provideService(CurrentCaller, caller), Effect.provide(TestDatabase)),
  ),
);

test(
  "preparation waits for a different report on the page and rechecks its revision",
  liveEffect(() =>
    Effect.gen(function* () {
      const input = yield* setup;
      const sql = yield* SqlClient.SqlClient;

      yield* sql`insert into insight_reports(owner,zone,preset,part,day,version)
        values (${owner},'UTC','today','skills',current_date-1,'old')`;

      const started = yield* Deferred.make<void>();
      const finish = yield* Deferred.make<void>();

      const report = yield* makeInsightRefresh(() =>
        Deferred.succeed(started, undefined).pipe(Effect.andThen(Deferred.await(finish))),
      );

      const checked = yield* Deferred.make<boolean>();
      let runs = 0;

      const skills = yield* makeInsightRefresh(() => Effect.sync(() => ++runs));

      const page = yield* Effect.forkScoped(
        report.read(input, "tools", Effect.die("unexpected live read")),
      );

      yield* Deferred.await(started);

      const preparing = yield* Effect.forkScoped(
        prepareInsights({
          overview: {
            ...report,
            idle: report.idle.pipe(Effect.tap((idle) => Deferred.succeed(checked, idle))),
          },
          skills,
          tools: report,
          turns: report,
          filters: report,
        }),
      );

      assert.equal(yield* Deferred.await(checked), false);
      yield* sql`delete from insight_reports where part='skills'`;
      yield* Deferred.succeed(finish, undefined);
      yield* Fiber.join(page);
      yield* Fiber.join(preparing);
      assert.equal(runs, 0);
      assert.deepEqual(yield* sql`select part from insight_reports`, [{ part: "tools" }]);
    }).pipe(Effect.provideService(CurrentCaller, caller), Effect.provide(TestDatabase)),
  ),
);

test(
  "moving a session discards the report but keeps the visit for preparation",
  liveEffect(() =>
    Effect.gen(function* () {
      const input = yield* setup;
      const sql = yield* SqlClient.SqlClient;
      const report = yield* makeInsightRefresh(() => Effect.succeed([]));

      yield* report.read(input, "skills", Effect.die("unexpected live read"));

      const visits = sql`select last_opened::text from insight_reports`;
      const opened = yield* visits;

      yield* sql`update history_sessions set assigned_project='orchard'`;
      assert.deepEqual(yield* sql.withTransaction(readStoredInsights(input, "skills")), {});

      const discarded = yield* sql`select revision from insight_reports`;

      yield* sql`update history_sessions set assigned_project='grove'`;
      assert.deepEqual(yield* sql`select revision from insight_reports`, discarded);
      yield* prepareInsights({
        overview: report,
        tools: report,
        turns: report,
        skills: report,
        filters: report,
      });
      assert.deepEqual(yield* sql.withTransaction(readStoredInsights(input, "skills")), {
        skills: [],
      });
      assert.deepEqual(yield* visits, opened);
    }).pipe(Effect.provideService(CurrentCaller, caller), Effect.provide(TestDatabase)),
  ),
);

test(
  "the worker batches invalidations and retries but prepares a new day immediately",
  liveEffect(() =>
    Effect.gen(function* () {
      yield* setup;
      const sql = yield* SqlClient.SqlClient;
      const clock = yield* TestClock.make();
      yield* clock.setTime(Date.parse("2026-12-28T23:28:00Z"));
      yield* sql`insert into insight_reports(owner,zone,preset,part,day,version)
        values (${owner},'UTC','today','skills','2026-12-27','old')`;

      const attempts: string[] = [];

      const report = yield* makeInsightRefresh((_, input) =>
        Effect.gen(function* () {
          attempts.push(input.to);

          if (attempts.length === 2) {
            return yield* Effect.die(new Error("failed to calculate"));
          }

          return [];
        }),
      );

      yield* keepPreparingInsights({
        overview: report,
        tools: report,
        turns: report,
        skills: report,
        filters: report,
      }).pipe(Effect.provideService(Clock.Clock, clock));

      const wait = Effect.sync(() => clock.stateUnsafe()).pipe(
        Effect.repeat({ until: (state) => state.sleeps.length > 0 }),
        Effect.map(({ sleeps, timestamp }) => (sleeps[0]?.[0] ?? timestamp) - timestamp),
      );

      const tick = Effect.gen(function* () {
        yield* clock.adjust(yield* wait);

        while ((yield* wait) < 60_000) {
          yield* clock.adjust(yield* wait);
        }
      });

      yield* tick;
      assert.deepEqual(attempts, ["2026-12-28"]);

      for (let minute = 1; minute <= 14; minute++) {
        yield* sql`update history_sessions set replaced=replaced+1`;
        yield* tick;
      }

      assert.equal(attempts.length, 1);
      yield* tick;
      assert.equal(attempts.length, 2);
      yield* tick.pipe(Effect.repeat({ times: 13 }));
      assert.equal(attempts.length, 2);
      yield* tick;
      assert.equal(attempts.length, 3);
      assert.deepEqual(yield* sql`select report from insight_reports`, [
        { report: '{"skills":[]}' },
      ]);
      yield* sql`update history_sessions set replaced=replaced+1`;
      yield* tick;
      assert.equal(attempts.length, 3);
      yield* tick;
      assert.deepEqual(attempts, ["2026-12-28", "2026-12-28", "2026-12-28", "2026-12-29"]);
    }).pipe(Effect.provide(TestDatabase)),
  ),
);

test(
  "preparing a cleared report waits for a purge to commit",
  liveEffect(() =>
    Effect.gen(function* () {
      const input = yield* setup;
      const sql = yield* SqlClient.SqlClient;

      const report = yield* makeInsightRefresh(() =>
        sql`select 1 from history_sessions where not purged`.pipe(
          Effect.map((rows) => rows.length),
        ),
      );

      assert.equal(yield* report.read(input, "tools", Effect.die("unexpected live read")), 1);
      yield* sql`update history_sessions set project='orchard'`;
      assert.deepEqual(yield* sql`select report from insight_reports`, [{ report: null }]);

      yield* overlapWrites(
        sql`update history_sessions set purged=true,project=null,events=0,target=0`,
        prepareInsights({
          overview: report,
          tools: report,
          turns: report,
          skills: report,
          filters: report,
        }),
      );

      assert.deepEqual(yield* sql`select report from insight_reports`, [{ report: '{"tools":0}' }]);
    }).pipe(Effect.provideService(CurrentCaller, caller), Effect.provide(TestDatabase)),
  ),
);

test(
  "stored overview and turn estimates expire when Claude usage changes",
  liveEffect(() =>
    Effect.gen(function* () {
      const input = yield* setup;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`insert into insight_reports(owner,zone,preset,part,day,version,report,last_opened)
        values (${owner},'UTC','today','overview',${input.to},'overview:1','{"overview":{"cost":15}}',now()),
          (${owner},'UTC','today','turns',${input.to},'turns:1','{"turns":[{"cost":15}]}',now()),
          (${owner},'UTC','today','skills',${input.to},'skills:2','{"skills":[]}',now())`;
      assert.deepEqual(yield* sql.withTransaction(readStoredInsights(input, undefined)), {
        skills: [],
      });
      assert.deepEqual(
        yield* sql`select part from insight_reports where report is null order by part`,
        [{ part: "overview" }, { part: "turns" }],
      );
    }).pipe(Effect.provideService(CurrentCaller, caller), Effect.provide(TestDatabase)),
  ),
);
