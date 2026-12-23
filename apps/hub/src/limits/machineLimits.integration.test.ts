import { randomUUID } from "node:crypto";

import { Clock, DateTime, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { AccountLimits, HomeLimits, LimitsTurn } from "@fleetfrog/protocol/domain/limits";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { demoMachines } from "../demo/demoFleetData.ts";
import { machineInfo } from "../demo/demoWorld.ts";
import { setup } from "../history/testHistory.ts";
import { recordLimits } from "./machineLimits.ts";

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
  const { machines, machineId: first, now, database } = hub;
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
      Effect.provide(database),
    );

  return { ...hub, first, second, report, at };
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
  "the hub refuses limits for an agent that is turned off, and from a machine without an owner",
  liveEffect(() =>
    Effect.gen(function* () {
      const { first, second, report, rpc, owner, machines, database } = yield* twoMachines;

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

      yield* SqlClient.SqlClient.use(
        (sql) => sql`update machines set owner=null where id=${second}`,
      ).pipe(Effect.provide(database));
      assert.deepEqual(yield* report(second, [read("shared", 10)]), wait(10));
      assert.deepEqual(yield* report(second, [unchanged]), wait(10));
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

      const selected = yield* grant(owner, {
        _tag: "IssueReader",
        id: randomUUID(),
        label: "Selected",
        projects: [project],
      });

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
    }),
  ),
);
