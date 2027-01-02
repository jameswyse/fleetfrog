import { randomUUID } from "node:crypto";

import { Clock, DateTime, Duration, Effect, Layer, Option, Schema, Stream } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { AccountLimits, HomeLimits, LimitsTurn } from "@fleetfrog/protocol/domain/limits";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { Email } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { AuthSettingsStore } from "../auth/authSettingsStore.ts";
import { installationWithMachine } from "../client/testInstallation.ts";
import { ChangeNotices } from "../dashboard/changeNotices.ts";
import { demoMachines } from "../demo/demoFleetData.ts";
import { machineInfo } from "../demo/demoWorld.ts";
import { setup } from "../history/testHistory.ts";
import { testHubConfig } from "../testHubConfig.ts";
import { readResets } from "./limitResets.ts";
import { askForLimits, readLimits, readPlanLimits, recordLimits } from "./machineLimits.ts";

import type { PastReset } from "@fleetfrog/protocol/domain/limits";

import type { OnlineMachines } from "./machineLimits.ts";

const home = "/pond/.codex";

const read = (account: string | null, usedPercent: number, fields: { home?: string } = {}) =>
  HomeLimits.cases.Read.make({
    tool: "codex",
    home,
    account,
    plan: "pro",
    windows: [{ minutes: 300, name: null, usedPercent, resetsAt: null }],
    ...fields,
  });

const decodeLimits = Schema.decodeUnknownEffect(Schema.toCodecJson(Schema.Array(AccountLimits)));

const unchanged = HomeLimits.cases.Unchanged.make({ tool: "codex", home });
const failed = HomeLimits.cases.Failed.make({ tool: "codex", home });

const readNow = LimitsTurn.cases.Read.make({ home: 0 });
const wait = (minutes: number) => LimitsTurn.cases.Wait.make({ seconds: minutes * 60 });

const twoMachines = Effect.gen(function* () {
  const hub = yield* setup;
  const { machines, machineId: first, now, auth, database } = hub;
  const [spec] = demoMachines;
  assert(spec);
  const second = MachineId.make(randomUUID());

  yield* machines.create({
    id: second,
    tokenHash: randomUUID(),
    info: machineInfo(spec, now, "1.0.0"),
    pairedAt: now,
    discoveryRoots: [],
    owner: null,
    purpose: null,
    features: { repositories: true, sessions: true },
  });

  const start = yield* Clock.currentTimeMillis;
  const clock = yield* TestClock.make();

  const at = (minute: number) => clock.setTime(start + minute * 60 * 1000);
  yield* at(0);

  const report = (
    machine: MachineId,
    homes: readonly HomeLimits[],
    online: readonly MachineId[] = [first, second],
  ) =>
    recordLimits({ machine, homes, online: new Set(online) }).pipe(
      Effect.provideService(Clock.Clock, clock),
      Effect.provideService(AuthSettingsStore, auth),
      Effect.provide([database, ChangeNotices.layer]),
    );

  return { ...hub, first, second, clock, report, at };
});

test(
  "computers signed in to one account take turns to read its limits",
  liveEffect(() =>
    Effect.gen(function* () {
      const { first, second, report, at } = yield* twoMachines;

      assert.deepEqual(yield* report(first, [unchanged]), readNow);
      assert.deepEqual(yield* report(first, [read("shared", 10)]), wait(10));
      yield* at(1);
      assert.deepEqual(yield* report(second, [unchanged]), readNow);
      assert.deepEqual(yield* report(second, [read("shared", 11)]), wait(10));

      yield* at(10);
      assert.deepEqual(yield* report(first, [unchanged]), wait(1));
      yield* at(11);
      assert.deepEqual(yield* report(first, [unchanged]), readNow);
      assert.deepEqual(yield* report(second, [unchanged]), wait(10));

      yield* at(21);
      assert.deepEqual(yield* report(first, [read("shared", 12)]), wait(10));
      yield* at(31);
      assert.deepEqual(yield* report(first, [unchanged]), wait(10));
      assert.deepEqual(yield* report(first, [unchanged], [first]), readNow);
      assert.deepEqual(yield* report(second, [read("other", 1)]), wait(10));
    }),
  ),
);

test(
  "only one computer gets the turn when two ask together after an outage",
  liveEffect(() =>
    Effect.gen(function* () {
      const { first, second, report, at } = yield* twoMachines;

      yield* report(first, [read("shared", 10)]);
      yield* report(second, [read("shared", 10)]);

      for (const minute of [60, 120, 180, 240]) {
        yield* at(minute);

        const turns = yield* Effect.all([report(first, [unchanged]), report(second, [unchanged])], {
          concurrency: "unbounded",
        });

        assert.deepEqual(
          turns.toSorted((left, right) => left._tag.localeCompare(right._tag)),
          [readNow, wait(10)],
        );
      }
    }),
  ),
);

test(
  "a computer that goes offline after its turn still leaves ten minutes before the next one",
  liveEffect(() =>
    Effect.gen(function* () {
      const { first, second, report, at } = yield* twoMachines;

      yield* report(first, [read("shared", 10)]);
      yield* report(second, [read("shared", 10)]);

      yield* at(10);
      assert.deepEqual(yield* report(first, [unchanged]), readNow);
      yield* at(11);
      assert.deepEqual(yield* report(second, [unchanged], [second]), wait(9));
      yield* at(20);
      assert.deepEqual(yield* report(second, [unchanged], [second]), readNow);
    }),
  ),
);

test(
  "a computer that keeps failing rests longer each time while the others carry on",
  liveEffect(() =>
    Effect.gen(function* () {
      const { first, second, report, at, rpc, owner } = yield* twoMachines;

      yield* report(first, [read("shared", 10)]);
      yield* report(second, [read("shared", 10)]);

      yield* at(10);
      assert.deepEqual(yield* report(first, [unchanged]), readNow);
      assert.deepEqual(yield* report(first, [failed]), wait(10));
      yield* at(20);
      assert.deepEqual(yield* report(first, [unchanged]), wait(10));
      assert.deepEqual(yield* report(second, [unchanged]), readNow);
      assert.deepEqual(yield* report(second, [read("shared", 20)]), wait(10));

      yield* at(30);
      assert.deepEqual(yield* report(second, [unchanged]), wait(10));
      assert.deepEqual(yield* report(first, [unchanged]), readNow);
      yield* report(first, [failed]);

      for (const minute of [40, 50, 60]) {
        yield* at(minute);
        assert.deepEqual(yield* report(first, [unchanged]), wait(10));
        assert.deepEqual(yield* report(second, [unchanged]), readNow);
        yield* report(second, [read("shared", minute)]);
      }

      for (const minute of [70, 130, 190]) {
        yield* at(minute - 1);
        assert.deepEqual(yield* report(first, [unchanged], [first]), wait(1));
        yield* at(minute);
        assert.deepEqual(yield* report(first, [unchanged], [first]), readNow);
        yield* report(first, [failed], [first]);
      }

      assert.match(yield* rpc(owner, { _tag: "Limits" }).pipe(Effect.map(({ value }) => value)), [
        { windows: [{ usedPercent: 60 }] },
      ]);
    }),
  ),
);

test(
  "homes on one computer are read one at a time, and take turns when they share an account",
  liveEffect(() =>
    Effect.gen(function* () {
      const { first, report, at } = yield* twoMachines;
      const work = { home: "/pond/.codex-work" };
      const unchangedWork = HomeLimits.cases.Unchanged.make({ tool: "codex", ...work });
      const readWork = LimitsTurn.cases.Read.make({ home: 1 });

      assert.deepEqual(yield* report(first, [unchanged, unchangedWork]), readNow);
      assert.deepEqual(yield* report(first, [read("shared", 10), unchangedWork]), readWork);
      assert.deepEqual(yield* report(first, [unchanged, read("shared", 10, work)]), wait(10));

      yield* at(10);
      assert.deepEqual(yield* report(first, [unchanged, unchangedWork]), readNow);
      assert.deepEqual(yield* report(first, [read("shared", 20), unchangedWork]), wait(10));
      yield* at(20);
      assert.deepEqual(yield* report(first, [unchanged, unchangedWork]), readWork);
    }),
  ),
);

test(
  "a program with no plan limits shows none and is asked again after ten minutes",
  liveEffect(() =>
    Effect.gen(function* () {
      const { first, report, at, rpc, owner } = yield* twoMachines;

      yield* report(first, [read("shared", 10)]);
      assert.deepEqual(
        yield* report(first, [HomeLimits.cases.NoLimits.make({ tool: "codex", home })]),
        wait(10),
      );
      assert.deepEqual((yield* rpc(owner, { _tag: "Limits" })).value, []);
      yield* at(10);
      assert.deepEqual(yield* report(first, [unchanged]), readNow);
    }),
  ),
);

test(
  "a reading is as old as the check it came from, and never from the future",
  liveEffect(() =>
    Effect.gen(function* () {
      const { first, report, at, reader } = yield* twoMachines;
      const now = yield* DateTime.now;
      const antigravity = { tool: "antigravity", home: "/pond/.gemini/antigravity-cli" } as const;

      const readings = (checkedAt: DateTime.Utc) =>
        report(first, [
          HomeLimits.cases.Read.make({ ...read("shared", 40), ...antigravity, checkedAt }),
        ]).pipe(Effect.andThen(reader.client("PlanLimits", {})));

      const [threeHoursOld] = yield* readings(DateTime.subtract(now, { hours: 3 }));

      assert(threeHoursOld);
      assert(threeHoursOld.ageSeconds >= 10_800 && threeHoursOld.ageSeconds < 10_900);

      yield* at(-30);
      const [fromTheFuture] = yield* readings(DateTime.add(now, { hours: 3 }));

      assert(fromTheFuture);
      assert(fromTheFuture.ageSeconds >= 1800 && fromTheFuture.ageSeconds < 1900);

      assert.deepEqual(yield* readings(DateTime.subtract(now, { days: 8 })), []);
    }),
  ),
);

test(
  "Grok Build is asked once an hour, and its spending reaches the owner and their agents",
  liveEffect(() =>
    Effect.gen(function* () {
      const { first, second, report, at, rpc, owner, reader } = yield* twoMachines;
      const grok = { tool: "grok-build", home: "/pond/.grok" } as const;
      const payAsYouGo = { used: 3.4, limit: null, currency: "USD" };
      const unchangedGrok = HomeLimits.cases.Unchanged.make(grok);

      const readGrok = HomeLimits.cases.Read.make({
        ...read("shared", 40),
        ...grok,
        plan: "Heron",
        payAsYouGo,
      });

      assert.deepEqual(yield* report(first, [unchangedGrok]), readNow);
      assert.deepEqual(yield* report(first, [readGrok]), wait(10));
      yield* at(59);
      assert.deepEqual(yield* report(first, [unchangedGrok]), wait(1));
      yield* at(60);
      assert.deepEqual(yield* report(first, [unchangedGrok]), readNow);
      assert.deepEqual(yield* report(first, [HomeLimits.cases.Failed.make(grok)]), wait(10));
      yield* at(119);
      assert.deepEqual(yield* report(first, [unchangedGrok]), wait(1));

      yield* report(second, [readGrok]);
      yield* at(120);
      assert.deepEqual(yield* report(first, [unchangedGrok]), wait(10));

      const expected = [{ tool: grok.tool, plan: "Heron", payAsYouGo }];

      const seen = yield* rpc(owner, { _tag: "Limits" }).pipe(
        Effect.flatMap(({ value }) => decodeLimits(value)),
      );

      assert.match(seen, expected);
      assert.match(yield* reader.client("PlanLimits", {}), expected);
    }),
  ),
);

test(
  "the hub refuses limits for an agent that is turned off, from a machine without an owner, and while sign-in is off",
  liveEffect(() =>
    Effect.gen(function* () {
      const { first, second, report, rpc, owner, machines, auth, database } = yield* twoMachines;

      const reports = Effect.all([
        report(first, [unchanged]),
        report(first, [read("shared", 10)]),
        rpc(owner, { _tag: "Limits" }).pipe(Effect.map(({ value }) => value)),
      ]);

      yield* machines.setSessionCollection({ machineId: first, tool: "codex", enabled: false });
      assert.deepEqual(yield* reports, [wait(10), wait(10), []]);
      yield* machines.setSessionCollection({ machineId: first, tool: "codex", enabled: true });
      assert.deepEqual(
        yield* rpc(owner, { _tag: "Limits" }).pipe(Effect.map(({ value }) => value)),
        [],
      );

      yield* auth.update((settings) => ({ ...settings, passwords: false }));
      assert.deepEqual(yield* report(first, [unchanged]), wait(10));
      yield* auth.update((settings) => ({ ...settings, passwords: true }));

      yield* SqlClient.SqlClient.use(
        (sql) => sql`update machines set owner=null where id=${second}`,
      ).pipe(Effect.provide(database));
      assert.deepEqual(yield* report(second, [read("shared", 10)]), wait(10));
      assert.deepEqual(yield* report(second, [unchanged]), wait(10));
    }),
  ),
);

test(
  "turning sessions off for a machine refuses its limits and hides the ones it sent",
  liveEffect(() =>
    Effect.gen(function* () {
      const { first, report, rpc, owner, machines } = yield* twoMachines;
      const limits = rpc(owner, { _tag: "Limits" }).pipe(Effect.map(({ value }) => value));

      yield* report(first, [read("shared", 10)]);
      assert.match(yield* limits, [{ tool: "codex" }]);
      yield* machines.setFeature({ machineId: first, feature: "sessions", enabled: false });
      assert.deepEqual(yield* limits, []);
      assert.deepEqual(yield* report(first, [unchanged]), wait(10));
      assert.deepEqual(yield* report(first, [read("shared", 20)]), wait(10));
    }),
  ),
);

test(
  "a hub won't start with sign-in off once it holds limits",
  liveEffect(() =>
    Effect.gen(function* () {
      const { auth, machineId, machines, database, signIn } = yield* installationWithMachine;
      yield* signIn("owner");

      const report = recordLimits({
        machine: machineId,
        homes: [read("shared", 10)],
        online: new Set([machineId]),
      }).pipe(
        Effect.provideService(AuthSettingsStore, auth),
        Effect.provide([database, ChangeNotices.layer]),
      );

      const openHub = Layer.build(
        Layer.fresh(AuthSettingsStore.layer).pipe(
          Layer.provide(Layer.merge(database, testHubConfig({ authModeOverride: "none" }))),
        ),
      );

      yield* auth.update((settings) => ({ ...settings, passwords: false }));
      yield* report;
      yield* openHub;
      yield* auth.update((settings) => ({ ...settings, passwords: true }));
      yield* report;
      assert.equal((yield* Effect.flip(openHub))._tag, "InvalidHubSetup");
      yield* machines.remove(machineId);
      assert.equal((yield* Effect.flip(openHub))._tag, "InvalidHubSetup");
    }),
  ),
);

test(
  "an owner sees each account's latest limits until its agent is turned off or a week passes",
  liveEffect(() =>
    Effect.gen(function* () {
      const { first, second, report, at, rpc, owner, signIn, reader, machines, database } =
        yield* twoMachines;

      const limits = (cookie: string) =>
        rpc(cookie, { _tag: "Limits" }).pipe(Effect.flatMap(({ value }) => decodeLimits(value)));

      yield* report(first, [read("shared", 10)]);
      yield* at(1);
      yield* report(second, [read("shared", 11)]);
      yield* report(first, [unchanged, read(null, 40, { home: "/pond/.codex-work" })]);

      const seen = yield* limits(owner);
      const shared = seen.find((account) => account.homes.length === 2);
      assert(shared);
      assert.notEqual(shared.key, "shared");
      assert.equal(new Set(seen.map((account) => account.key)).size, 2);

      assert.match(
        seen.toSorted((left, right) => right.homes.length - left.homes.length),
        [
          {
            tool: "codex",
            plan: "ChatGPT Pro 200",
            windows: [{ usedPercent: 11 }],
            homes: [{}, {}],
          },
          {
            windows: [{ usedPercent: 40 }],
            homes: [{ machine: first, home: "/pond/.codex-work" }],
          },
        ],
      );
      assert.deepEqual(yield* limits(yield* signIn("other")), []);
      assert.equal((yield* Effect.flip(reader.client("Limits", {})))._tag, "Denied");

      yield* report(first, [read("other", 20)]);
      const changed = yield* limits(owner);
      assert.equal(changed.length, 2);
      assert.equal(changed.find((account) => account.homes[0].machine === second)?.key, shared.key);
      assert.notEqual(
        changed.find((account) => account.homes[0].machine === first)?.key,
        shared.key,
      );

      yield* report(first, []);
      yield* machines.setSessionCollection({ machineId: second, tool: "codex", enabled: false });
      assert.deepEqual(yield* limits(owner), []);

      yield* machines.setSessionCollection({ machineId: second, tool: "codex", enabled: true });
      assert.match(yield* limits(owner), [{ homes: [{ machine: second, home }] }]);
      yield* SqlClient.SqlClient.use(
        (sql) =>
          sql`update machines set limits_json=regexp_replace(limits_json,'"readAt":"\\d{4}','"readAt":"2020')`,
      ).pipe(Effect.provide(database));
      assert.deepEqual(yield* limits(owner), []);
    }),
  ),
);

test(
  "credits and resets reach the owner and their agents, and drop out as they expire",
  liveEffect(() =>
    Effect.gen(function* () {
      const { first, report, at, rpc, owner, reader } = yield* twoMachines;
      const now = yield* DateTime.now;
      const credits = { balance: 12.5, unlimited: false, paying: true };
      const kept = { count: 1, name: "Full reset", expiresAt: DateTime.add(now, { days: 3 }) };
      const lapsed = { ...kept, expiresAt: DateTime.subtract(now, { minutes: 1 }) };
      const undetailed = { count: 2, name: null, expiresAt: null };

      yield* at(-10);
      yield* report(first, [
        HomeLimits.cases.Read.make({
          ...read("shared", 100),
          credits,
          resets: [lapsed, kept, undetailed],
        }),
      ]);
      yield* report(first, [unchanged]);

      const [account] = yield* rpc(owner, { _tag: "Limits" }).pipe(
        Effect.flatMap(({ value }) => decodeLimits(value)),
      );

      assert.deepEqual(account?.credits, credits);
      assert.deepEqual(account?.resets?.slice(-2), [kept, undetailed]);

      const [plan] = yield* reader.client("PlanLimits", {});

      assert.deepEqual(plan?.credits, credits);
      assert.deepEqual(
        plan?.resets?.map(({ count, name }) => ({ count, name })),
        [
          { count: 1, name: "Full reset" },
          { count: 2, name: null },
        ],
      );
    }),
  ),
);

test(
  "limits saved by an earlier version still read",
  liveEffect(() =>
    Effect.gen(function* () {
      const { first, rpc, owner, reader, database } = yield* twoMachines;
      const saved = DateTime.formatIso(yield* DateTime.now);

      const earlier = JSON.stringify([
        {
          tool: "claude-code",
          home: "/pond/.claude",
          triedAt: saved,
          failures: 0,
          reading: {
            account: "earlier",
            plan: "max",
            windows: [{ minutes: 10_080, name: null, usedPercent: 40, resetsAt: null }],
            readAt: saved,
          },
        },
      ]);

      yield* SqlClient.SqlClient.use(
        (sql) => sql`update machines set limits_json=${earlier} where id=${first}`,
      ).pipe(Effect.provide(database));

      for (const limits of [
        (yield* rpc(owner, { _tag: "Limits" })).value,
        yield* reader.client("PlanLimits", {}),
      ]) {
        assert.match<unknown>(limits, [
          { tool: "claude-code", plan: "Max", windows: [{ usedPercent: 40 }] },
        ]);
      }
    }),
  ),
);

test(
  "plan limits require session access to all projects, even when a selection covers every project today",
  liveEffect(() =>
    Effect.gen(function* () {
      const { first, report, at, grant, owner, rpc, project, reader, editor } = yield* twoMachines;

      yield* at(-30);
      yield* report(first, [
        read("shared", 15),
        read("another", 40, { home: "/pond/.codex-work" }),
      ]);

      const plans = yield* reader.client("PlanLimits", {});
      assert.deepEqual(new Set(plans.map((plan) => plan.accountNumber)), new Set([1, 2]));
      assert.deepEqual(
        new Set(plans.map((plan) => plan.windows[0]?.usedPercent)),
        new Set([15, 40]),
      );

      for (const plan of plans) {
        assert(plan.ageSeconds >= 1800 && plan.ageSeconds < 1900);
      }

      assert.equal((yield* Effect.flip(editor.client("PlanLimits", {})))._tag, "Denied");

      const selected = yield* grant(owner, "read", [project]);

      const update = {
        _tag: "Update",
        id: selected.id,
        revision: 1,
        label: "Selected",
        projects: [project],
        historyRead: true,
      };

      assert.equal((yield* rpc(owner, update)).outcome, "Success");
      assert.equal((yield* Effect.flip(selected.client("PlanLimits", {})))._tag, "Denied");
      assert.equal((yield* Effect.flip(selected.client("RefreshLimits", {})))._tag, "Denied");
    }),
  ),
);

const refreshes = { capabilities: { refreshesLimits: true } };
const tooOld = { capabilities: {} };

const refreshingMachines = Effect.gen(function* () {
  const hub = yield* twoMachines;
  const { first, second, database, clock, users } = hub;
  const { id } = Option.getOrThrow(yield* users.findByEmail(Email.make("owner@example.test")));

  const run = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
    effect.pipe(Effect.provideService(Clock.Clock, clock), Effect.provide(database));

  const everyone: OnlineMachines = new Map([
    [first, refreshes],
    [second, refreshes],
  ]);

  const press = (online = everyone) =>
    run(SqlClient.SqlClient.use((sql) => sql.withTransaction(askForLimits(id, online))));

  const check = (online = everyone) =>
    run(readLimits(id, online)).pipe(Effect.map(([account]) => account?.check));

  return { ...hub, everyone, press, check };
});

test(
  "a refresh has one computer read an account again before it is due, however often it is pressed",
  liveEffect(() =>
    Effect.gen(function* () {
      const { first, second, report, at, press, check } = yield* refreshingMachines;

      yield* report(first, [read("shared", 10)]);
      yield* report(second, [read("shared", 10)]);
      yield* at(5);

      const [one, two] = yield* Effect.all([press(), press()], { concurrency: "unbounded" });
      const asked = [...one, ...two];
      const [reader] = asked;
      const other = reader === first ? second : first;

      assert.equal(asked.length, 1);
      assert(reader);
      assert.equal(yield* check(), "reading");
      assert.equal((yield* report(other, [unchanged]))._tag, "Wait");
      assert.deepEqual(yield* report(reader, [unchanged]), readNow);
      assert.deepEqual(yield* press(), []);
      assert.equal((yield* report(reader, [unchanged]))._tag, "Wait");

      yield* report(reader, [read("shared", 90)]);
      assert.equal(yield* check(), "ready");
      assert.deepEqual(yield* press(), []);

      yield* at(6);
      assert.equal((yield* press()).length, 1);
    }),
  ),
);

test(
  "a refresh prefers a computer that is online and whose last read worked",
  liveEffect(() =>
    Effect.gen(function* () {
      const { first, second, report, at, press } = yield* refreshingMachines;

      yield* report(second, [read("shared", 10)]);
      yield* at(1);
      yield* report(first, [read("shared", 10)]);
      yield* report(first, [failed]);

      yield* at(5);
      assert.deepEqual(yield* press(), [second]);

      yield* at(5.5);
      assert.deepEqual(yield* press(new Map([[first, refreshes]])), [first]);
      assert.equal((yield* report(second, [unchanged]))._tag, "Wait");
    }),
  ),
);

test(
  "a refresh can use a computer that is back after more than a week away",
  liveEffect(() =>
    Effect.gen(function* () {
      const { first, second, report, at, press, check } = yield* refreshingMachines;
      const back: OnlineMachines = new Map([[second, refreshes]]);

      yield* at(-8 * 24 * 60);
      yield* report(second, [read("shared", 10)]);
      yield* at(-5);
      yield* report(first, [read("shared", 20)]);
      yield* at(0);

      assert.equal(yield* check(back), "ready");
      assert.deepEqual(yield* press(back), [second]);
      assert.deepEqual(yield* report(second, [unchanged], [second]), readNow);
    }),
  ),
);

test(
  "an account that can't be read says why and keeps its last reading",
  liveEffect(() =>
    Effect.gen(function* () {
      const { first, report, at, press, check, everyone, rpc, owner } = yield* refreshingMachines;
      const outdated: OnlineMachines = new Map([[first, tooOld]]);

      yield* at(-10);
      yield* report(first, [read("shared", 10)]);
      yield* at(-5);

      assert.equal(yield* check(new Map()), "machine-offline");
      assert.deepEqual(yield* press(new Map()), []);
      assert.equal(yield* check(outdated), "agent-outdated");
      assert.deepEqual(yield* press(outdated), []);

      yield* press();
      yield* report(first, [unchanged]);
      yield* report(first, [failed]);
      assert.equal(yield* check(), "failed");
      assert.deepEqual(yield* press(), []);

      yield* at(-3);
      assert.deepEqual(yield* press(), [first]);
      assert.equal(yield* check(), "reading");
      yield* at(-0.5);
      assert.equal(yield* check(everyone), "failed");
      assert.equal((yield* report(first, [unchanged]))._tag, "Wait");
      assert.match((yield* rpc(owner, { _tag: "Limits" })).value, [
        { windows: [{ usedPercent: 10 }] },
      ]);
    }),
  ),
);

test(
  "an account isn't marked as failed once another computer has answered, however old its answer is",
  liveEffect(() =>
    Effect.gen(function* () {
      const { first, second, report, at, check } = yield* refreshingMachines;
      const antigravity = { tool: "antigravity", home: "/pond/.gemini/antigravity-cli" } as const;
      const checkedAt = yield* DateTime.now;

      const answer = HomeLimits.cases.Read.make({
        ...read("shared", 40),
        ...antigravity,
        checkedAt,
      });

      yield* report(first, [answer]);
      yield* at(20);
      yield* report(first, [HomeLimits.cases.Failed.make(antigravity)]);
      assert.equal(yield* check(), "failed");

      yield* at(30);
      yield* report(second, [answer]);
      assert.equal(yield* check(), "ready");

      yield* at(40);
      yield* report(second, [HomeLimits.cases.Failed.make(antigravity)]);
      assert.equal(yield* check(), "failed");
    }),
  ),
);

test(
  "a refresh never reads an agent whose collection is turned off",
  liveEffect(() =>
    Effect.gen(function* () {
      const { first, second, report, at, press, machines } = yield* refreshingMachines;

      const turn = (machineId: MachineId, enabled: boolean) =>
        machines.setSessionCollection({ machineId, tool: "codex", enabled });

      yield* report(first, [read("shared", 10)]);
      yield* at(1);
      yield* report(second, [read("shared", 10)]);
      yield* at(5);
      yield* turn(second, false);
      assert.deepEqual(yield* press(), [first]);

      yield* turn(first, false);
      yield* at(10);
      assert.deepEqual(yield* press(), []);
      assert.equal((yield* report(first, [unchanged]))._tag, "Wait");
    }),
  ),
);

test(
  "refreshing limits requires session access across all of the owner's projects",
  liveEffect(() =>
    Effect.gen(function* () {
      const { first, report, at, agents, rpc, owner, signIn, reader, editor } =
        yield* refreshingMachines;

      const commands = yield* agents.connect({
        machineId: first,
        capabilities: {
          allowedTiers: [],
          policyReadable: true,
          updatesItself: false,
          refreshesLimits: true,
        },
      });

      const refresh = { _tag: "RefreshLimits" };

      yield* at(-10);
      yield* report(first, [read("shared", 10)]);

      const stranger = yield* signIn("other", "user");
      assert.equal((yield* rpc(stranger, refresh)).outcome, "Success");
      assert.equal((yield* Effect.flip(editor.client("RefreshLimits", {})))._tag, "Denied");
      assert.match((yield* rpc(owner, { _tag: "Limits" })).value, [{ check: "ready" }]);

      yield* reader.client("RefreshLimits", {});
      assert.match((yield* rpc(owner, { _tag: "Limits" })).value, [{ check: "reading" }]);
      assert.equal((yield* rpc(owner, refresh)).outcome, "Success");
      assert.match((yield* rpc(owner, { _tag: "Limits" })).value, [{ check: "reading" }]);

      const sent = yield* commands.pipe(
        Stream.filter(({ _tag }) => _tag !== "Configure"),
        Stream.runHead,
      );

      assert.equal(Option.getOrThrow(sent)._tag, "RefreshLimits");
    }),
  ),
);

const week = 7 * 24 * 60;

const resettingMachines = Effect.gen(function* () {
  const hub = yield* refreshingMachines;
  const { users, database, clock } = hub;
  const { id } = Option.getOrThrow(yield* users.findByEmail(Email.make("owner@example.test")));
  const start = yield* DateTime.now.pipe(Effect.provideService(Clock.Clock, clock));

  const weekly = (
    usedPercent: number,
    dueInMinutes: number,
    fields: { account?: string | null; home?: string } = {},
  ) =>
    HomeLimits.cases.Read.make({
      ...read("shared", usedPercent),
      windows: [
        {
          minutes: week,
          name: null,
          usedPercent,
          resetsAt: DateTime.add(start, { minutes: dueInMinutes }),
        },
      ],
      ...fields,
    });

  const resets = (owner = id) =>
    readResets(owner).pipe(
      Effect.map((found) =>
        found.map(({ usedPercent, kind, lastReadAt, noticedAt }) => ({
          usedPercent,
          kind,
          between: [lastReadAt, noticedAt].map((at) =>
            Math.round((at.epochMilliseconds - start.epochMilliseconds) / 60_000),
          ),
        })),
      ),
      Effect.provide(database),
    );

  return { ...hub, id, weekly, resets };
});

test(
  "one reset is one record, however many computers read the account",
  liveEffect(() =>
    Effect.gen(function* () {
      const { first, second, report, at, weekly, resets } = yield* resettingMachines;

      yield* report(first, [weekly(60, 2000)]);
      yield* at(10);
      yield* report(second, [weekly(62, 2000)]);
      yield* at(20);
      yield* report(first, [weekly(0, week + 15)]);
      yield* at(30);
      yield* report(second, [weekly(1, week + 15)]);
      yield* report(first, [unchanged]);

      assert.deepEqual(yield* resets(), [{ usedPercent: 62, kind: "early", between: [10, 20] }]);
    }),
  ),
);

test(
  "a reset whose time moves hours before its use is cleared is one record of a reset that was due",
  liveEffect(() =>
    Effect.gen(function* () {
      const { first, second, report, at, weekly, resets } = yield* resettingMachines;

      yield* report(first, [weekly(45, 5)]);
      yield* at(10);
      yield* report(second, [weekly(45, week + 5)]);
      yield* at(140);
      yield* report(first, [weekly(45, week + 5)]);
      yield* at(150);
      yield* report(second, [weekly(0, week + 5)]);

      assert.deepEqual(yield* resets(), [{ usedPercent: 45, kind: "scheduled", between: [0, 10] }]);
    }),
  ),
);

test(
  "a reset whose next period starts when the limit is next used is one record too",
  liveEffect(() =>
    Effect.gen(function* () {
      const { first, report, at, weekly, resets } = yield* resettingMachines;

      yield* report(first, [weekly(45, 5)]);
      yield* at(30);
      yield* report(first, [weekly(45, week + 25)]);
      yield* at(150);
      yield* report(first, [weekly(0, week + 25)]);

      assert.deepEqual(yield* resets(), [{ usedPercent: 45, kind: "scheduled", between: [0, 30] }]);
    }),
  ),
);

test(
  "a reset noticed a week late doesn't hide the next one, whose use is cleared hours late",
  liveEffect(() =>
    Effect.gen(function* () {
      const { first, report, at, weekly, resets } = yield* resettingMachines;
      const day = 24 * 60;

      yield* report(first, [weekly(45, day)]);
      yield* at(8 * day + 60);
      yield* report(first, [weekly(30, 15 * day)]);
      yield* at(8 * day + 150);
      yield* report(first, [weekly(0, 15 * day)]);

      assert.deepEqual(yield* resets(), [
        { usedPercent: 30, kind: "scheduled", between: [8 * day + 60, 8 * day + 150] },
        { usedPercent: 45, kind: "scheduled", between: [0, 8 * day + 60] },
      ]);
    }),
  ),
);

test(
  "a reset whose use is cleared hours after an unseen move of its time is recorded as due then",
  liveEffect(() =>
    Effect.gen(function* () {
      const { first, report, at, weekly, resets, id, database } = yield* resettingMachines;

      yield* report(first, [weekly(45, week + 5)]);
      yield* at(150);
      yield* report(first, [weekly(0, week + 5)]);

      assert.deepEqual(yield* resets(), [
        { usedPercent: 45, kind: "scheduled", between: [0, 150] },
      ]);
      assert.deepEqual(
        (yield* readResets(id).pipe(Effect.provide(database))).map(
          ({ dueAt, lastReadAt }) => dueAt && DateTime.distance(lastReadAt, dueAt),
        ),
        [Duration.minutes(5)],
      );
    }),
  ),
);

test(
  "a computer that was away doesn't record a reset the hub already has",
  liveEffect(() =>
    Effect.gen(function* () {
      const { first, second, report, at, weekly, resets } = yield* resettingMachines;

      yield* report(first, [weekly(60, 2000)]);
      yield* at(10);
      yield* report(second, [weekly(0, week + 5)]);
      yield* report(second, [weekly(40, 3000, { account: "other" })]);
      yield* at(500);
      yield* report(first, [weekly(3, week + 5)]);

      assert.deepEqual(yield* resets(), [{ usedPercent: 60, kind: "early", between: [0, 10] }]);
    }),
  ),
);

test(
  "a reading that another computer's overtook is left out",
  liveEffect(() =>
    Effect.gen(function* () {
      const { first, second, report, at, weekly, resets } = yield* resettingMachines;

      yield* report(first, [weekly(60, 2000)]);
      yield* at(10);
      assert.deepEqual(yield* report(first, [unchanged]), readNow);
      yield* at(11);
      yield* report(second, [weekly(1, 2000)]);
      yield* at(12);
      yield* report(first, [weekly(60, 2000)]);
      yield* at(22);
      yield* report(second, [weekly(2, 2000)]);

      assert.deepEqual(yield* resets(), [{ usedPercent: 60, kind: "early", between: [0, 11] }]);
    }),
  ),
);

test(
  "a reading with its own check time counts when it is the newest, whoever was asked first",
  liveEffect(() =>
    Effect.gen(function* () {
      const { first, second, report, at, weekly, resets } = yield* resettingMachines;
      const start = yield* DateTime.now;
      const antigravity = { tool: "antigravity", home: "/pond/.gemini/antigravity-cli" } as const;

      const checked = (usedPercent: number, minutes: number) => ({
        ...weekly(usedPercent, 2000),
        ...antigravity,
        checkedAt: DateTime.add(start, { minutes }),
      });

      yield* at(10);
      yield* report(second, [HomeLimits.cases.Unchanged.make(antigravity)]);
      yield* at(20);
      yield* report(first, [checked(60, 12)]);
      yield* report(second, [checked(0, 14)]);

      assert.deepEqual(yield* resets(), [{ usedPercent: 60, kind: "early", between: [12, 14] }]);
    }),
  ),
);

test(
  "computers that name one plan differently still share its resets",
  liveEffect(() =>
    Effect.gen(function* () {
      const { first, second, report, at, weekly, resets } = yield* resettingMachines;
      const claude = { tool: "claude-code", home: "/pond/.claude" } as const;

      yield* report(first, [{ ...weekly(60, 2000), ...claude, plan: "max" }]);
      yield* at(10);
      yield* report(second, [{ ...weekly(0, week + 5), ...claude, plan: "Claude Max" }]);

      assert.deepEqual(yield* resets(), [{ usedPercent: 60, kind: "early", between: [0, 10] }]);
    }),
  ),
);

test(
  "accounts are compared only with themselves, and folders without one stay apart",
  liveEffect(() =>
    Effect.gen(function* () {
      const { first, second, report, at, weekly, resets } = yield* resettingMachines;
      const unnamed = { account: null };

      yield* report(first, [weekly(60, 2000), weekly(50, 2000, { home: "/pond/a", ...unnamed })]);
      yield* report(second, [weekly(70, 2000, { home: "/pond/a", ...unnamed })]);
      yield* at(10);
      yield* report(first, [weekly(0, week, { account: "other" })]);
      yield* report(second, [weekly(0, week + 5, { home: "/pond/a", ...unnamed })]);

      assert.deepEqual(yield* resets(), [{ usedPercent: 70, kind: "early", between: [0, 10] }]);
    }),
  ),
);

test(
  "resets stay with the owner after the computer is removed, and nobody else gets them",
  liveEffect(() =>
    Effect.gen(function* () {
      const { first, second, report, at, weekly, resets, machines, signIn, users, database } =
        yield* resettingMachines;

      yield* report(first, [weekly(60, 2000)]);
      yield* at(10);
      yield* report(first, [weekly(0, week + 5)]);
      yield* machines.remove(first);
      assert.equal((yield* resets()).length, 1);

      yield* signIn("other");
      const other = Option.getOrThrow(yield* users.findByEmail(Email.make("other@example.test")));

      yield* SqlClient.SqlClient.use(
        (sql) => sql`update machines set owner=${other.id} where id=${second}`,
      ).pipe(Effect.provide(database));

      yield* at(20);
      yield* report(second, [weekly(0, week + 5)]);
      assert.deepEqual(yield* resets(other.id), []);
      assert.equal((yield* resets()).length, 1);
    }),
  ),
);

test(
  "the hub records no resets where it refuses limits",
  liveEffect(() =>
    Effect.gen(function* () {
      const { first, report, at, weekly, resets, machines, auth, database } =
        yield* resettingMachines;

      const resetWhileRefused = Effect.fnUntraced(function* (minute: number) {
        yield* at(minute);
        yield* report(first, [weekly(60, 2000)]);
        yield* at(minute + 10);
        yield* report(first, [weekly(0, week + minute + 5)]);
        assert.deepEqual(yield* resets(), []);
      });

      yield* machines.setSessionCollection({ machineId: first, tool: "codex", enabled: false });
      yield* resetWhileRefused(0);
      yield* machines.setSessionCollection({ machineId: first, tool: "codex", enabled: true });
      yield* machines.setFeature({ machineId: first, feature: "sessions", enabled: false });
      yield* resetWhileRefused(20);
      yield* machines.setFeature({ machineId: first, feature: "sessions", enabled: true });
      yield* auth.update((settings) => ({ ...settings, passwords: false }));
      yield* resetWhileRefused(40);

      assert.deepEqual(
        yield* SqlClient.SqlClient.use((sql) => sql`select * from limit_readings`).pipe(
          Effect.provide(database),
        ),
        [],
      );
    }),
  ),
);

test(
  "an account lists its own resets from the last 90 days, one for all the limits that reset together",
  liveEffect(() =>
    Effect.gen(function* () {
      const { first, report, at, weekly, clock, database, auth, id } = yield* resettingMachines;
      const day = 24 * 60;
      const start = yield* DateTime.now.pipe(Effect.provideService(Clock.Clock, clock));

      const both = (usedPercent: number, usedByFable: number, dueInMinutes: number) => {
        const reading = weekly(usedPercent, dueInMinutes);
        const [window] = reading.windows;
        assert(window);

        return {
          ...reading,
          windows: [window, { ...window, name: "Fable", usedPercent: usedByFable }],
        };
      };

      const listed = Effect.gen(function* () {
        const accounts = yield* readLimits(id, new Map());
        const plans = yield* readPlanLimits({ owner: id, projects: "all" });
        const pastResets = accounts.map((account) => account.pastResets);

        assert.deepEqual<unknown>(
          plans.map((plan) => plan.pastResets),
          pastResets,
        );

        return pastResets;
      }).pipe(
        Effect.provideService(Clock.Clock, clock),
        Effect.provideService(AuthSettingsStore, auth),
        Effect.provide(database),
      );

      yield* report(first, [both(60, 80, 2000), weekly(5, 2000, { account: "b", home: "/b" })]);
      yield* at(10);
      yield* report(first, [both(0, 0, week + 5), weekly(6, 2000, { account: "b", home: "/b" })]);

      const early: PastReset = {
        kind: "early",
        dueAt: DateTime.add(start, { minutes: 2000 }),
        lastReadAt: start,
        noticedAt: DateTime.add(start, { minutes: 10 }),
        limits: [
          { name: null, minutes: week, usedPercent: 60 },
          { name: "Fable", minutes: week, usedPercent: 80 },
        ],
      };

      const lists = yield* listed;
      assert.equal(lists.length, 2);
      assert.deepEqual(lists.flat(), [early]);

      yield* at(89 * day);
      yield* report(first, [both(1, 1, 90 * day)]);
      assert.deepEqual((yield* listed).flat().at(-1), early);
      yield* at(91 * day);
      yield* report(first, [both(1, 1, 97 * day)]);
      assert.notContains(JSON.stringify(yield* listed), '"kind":"early"');
    }),
  ),
);
