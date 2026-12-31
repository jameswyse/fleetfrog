import { randomUUID } from "node:crypto";

import { DateTime, Effect, Stream } from "effect";
import { assert, test } from "ubqtest";

import { alertPath } from "@fleetfrog/protocol/domain/alert";
import { HomeLimits } from "@fleetfrog/protocol/domain/limits";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { Email } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { testAnswer } from "../alerts/testAlerts.ts";
import { installationWithMachine } from "../client/testInstallation.ts";
import { demoMachines } from "../demo/demoFleetData.ts";
import { machineInfo } from "../demo/demoWorld.ts";
import { issueAgentToken } from "../pairing/agentTokens.ts";

import type { AgentCapabilities } from "@fleetfrog/protocol/domain/action";
import type { UserId } from "@fleetfrog/protocol/domain/user";

const capabilities: AgentCapabilities = {
  allowedTiers: ["sessions"],
  policyReadable: true,
  updatesItself: false,
  refreshesLimits: true,
};

const reading = (account: string, usedPercent: number, resetsAt: DateTime.Utc | null = null) =>
  HomeLimits.cases.Read.make({
    tool: "codex",
    home: "/pond/.codex",
    account,
    plan: "pro",
    windows: [{ minutes: 7 * 24 * 60, name: null, usedPercent, resetsAt }],
    credits: { balance: 12.5, unlimited: false, paying: true },
    payAsYouGo: { used: 3.4, limit: null, currency: "USD" },
  });

const twoMacs = Effect.gen(function* () {
  const hub = yield* installationWithMachine;
  const { agent, asMachine, users, machines, now, sql } = hub;

  const addUser = (name: string) =>
    users.create({
      email: Email.make(`${name}@example.test`),
      displayName: name,
      passwordHash: null,
      role: "admin",
    });

  const owner = yield* addUser("owner");
  const other = yield* addUser("other");
  yield* sql`update machines set owner=${owner.id} where id=${hub.machineId}`;

  const pair = Effect.fnUntraced(function* (ownedBy: UserId) {
    const [spec] = demoMachines;
    assert(spec);
    const id = MachineId.make(randomUUID());
    const { token, tokenHash } = issueAgentToken();
    yield* machines.create({
      id,
      tokenHash,
      info: machineInfo(spec, now, "1.0.0"),
      pairedAt: now,
      discoveryRoots: [],
      owner: ownedBy,
      purpose: null,
      features: { repositories: true, sessions: true },
    });

    return { id, options: { headers: { authorization: `Bearer ${token}` } } };
  });

  const laptop = yield* pair(owner.id);
  const stranger = yield* pair(other.id);

  yield* agent.ReportLimits({ homes: [reading("shared", 62)] }, asMachine);

  const read = (options: typeof asMachine, refresh = false) =>
    agent.ReadMenuBar({ refresh }, options);

  return { ...hub, laptop, stranger, read };
});

test(
  "a Mac's menu shows its owner's limits from every machine, without where they came from or what was spent",
  liveEffect(() =>
    Effect.gen(function* () {
      const { laptop, stranger, read, agent } = yield* twoMacs;
      const { limits } = yield* read(laptop.options);
      const [plan] = limits;
      assert(plan);

      assert.deepEqual(limits, [
        {
          tool: "codex",
          plan: "ChatGPT Pro 200",
          readAt: plan.readAt,
          checking: false,
          windows: [
            { minutes: 7 * 24 * 60, model: null, usedPercent: 62, resetsAt: null, pace: null },
          ],
        },
      ]);

      yield* agent.ReportLimits({ homes: [reading("their own", 7)] }, stranger.options);
      assert.match((yield* read(stranger.options)).limits, [{ windows: [{ usedPercent: 7 }] }]);
      assert.equal((yield* read(laptop.options)).limits.length, 1);
    }),
  ),
);

test(
  "a machine reads the names of the machines linked with it, online or not, until it's unlinked",
  liveEffect(() =>
    Effect.gen(function* () {
      const { machineId, asMachine, laptop, stranger, read, machines } = yield* twoMacs;

      const link = (id: MachineId, linkGroup?: string) =>
        machines.recordPermissions(id, {
          allowedTiers: [],
          policyReadable: true,
          ...(linkGroup && { linkGroup }),
        });

      const linked = (options: typeof asMachine) =>
        read(options).pipe(Effect.map(({ linkedMachines }) => linkedMachines));

      yield* machines.rename({ machineId, customName: "Orchard" });
      yield* machines.rename({ machineId: laptop.id, customName: "Laptop" });
      yield* machines.rename({ machineId: stranger.id, customName: "Pond" });
      assert.deepEqual(yield* linked(asMachine), []);

      yield* link(machineId, "one");
      yield* link(laptop.id, "one");
      yield* link(stranger.id, "two");
      assert.deepEqual(yield* linked(asMachine), ["Laptop"]);
      assert.deepEqual(yield* linked(stranger.options), []);

      yield* link(stranger.id, "one");
      assert.deepEqual(yield* linked(asMachine), ["Laptop", "Pond"]);

      yield* link(machineId);
      assert.deepEqual(yield* linked(asMachine), []);
      assert.deepEqual(yield* linked(laptop.options), ["Pond"]);
    }),
  ),
);

test(
  "a Mac's menu lists the fleet's alerts only while its owner is an admin and shares sessions there",
  liveEffect(() =>
    Effect.gen(function* () {
      const { laptop, read, machines, alerts, sql } = yield* twoMacs;
      const admin = { role: "admin", signedIn: true } as const;
      yield* alerts.settle([testAnswer("fly")]);

      const listed = read(laptop.options).pipe(Effect.map((answer) => answer.alerts));

      const sessions = (enabled: boolean) =>
        machines.setFeature({ machineId: laptop.id, feature: "sessions", enabled });

      const [alert] = yield* listed;
      assert(alert);
      assert.equal(alert.title, "fly isn't working");
      assert.deepEqual(Object.keys(alert).toSorted(), ["detail", "id", "path", "title"]);
      assert.equal(alert.path, alertPath(alert.id));

      const dismiss = (dismissed: boolean) =>
        alerts.dismiss(admin, { id: alert.id, dismissed }, () => Effect.void);

      yield* dismiss(true);
      assert.deepEqual(yield* listed, []);
      yield* dismiss(false);
      assert.equal((yield* listed).length, 1);

      yield* sessions(false);
      assert.deepEqual(yield* listed, []);
      yield* sessions(true);

      yield* sql`update users set role='user' where email='owner@example.test'`;
      assert.deepEqual(yield* listed, []);
    }),
  ),
);

test(
  "a Mac without agent sessions, an owner or sign-in gets no limits and can't ask for a check",
  liveEffect(() =>
    Effect.gen(function* () {
      const { laptop, read, machines, machineId, agents, auth, sql } = yield* twoMacs;
      const commands = yield* agents.connect({ machineId, capabilities });

      yield* sql`update machines set limits_json=regexp_replace(limits_json,'"triedAt":"\\d{4}','"triedAt":"2020')`;

      const refused = read(laptop.options, true).pipe(
        Effect.map(({ limits }) => assert.deepEqual(limits, [])),
      );

      const sessions = (enabled: boolean) =>
        machines.setFeature({ machineId: laptop.id, feature: "sessions", enabled });

      yield* sessions(false);
      yield* refused;
      yield* sessions(true);

      yield* auth.update((settings) => ({ ...settings, passwords: false }));
      yield* refused;
      yield* auth.update((settings) => ({ ...settings, passwords: true }));

      yield* sql`update machines set owner=null where id=${laptop.id}`;
      yield* refused;

      yield* agents.disconnect(machineId);
      const sent = yield* Stream.runCollect(commands);
      assert.deepEqual(
        sent.map(({ _tag }) => _tag),
        ["Configure"],
      );
    }),
  ),
);

test(
  "opening the menu checks the limits on the machine that holds them, at most once a minute, and says while it does",
  liveEffect(() =>
    Effect.gen(function* () {
      const { laptop, read, agent, asMachine, machineId, agents, sql } = yield* twoMacs;
      const commands = yield* agents.connect({ machineId, capabilities });

      yield* read(laptop.options, true);
      yield* sql`update machines set limits_json=regexp_replace(limits_json,'"triedAt":"\\d{4}','"triedAt":"2020')`;

      const checking = (refresh: boolean) =>
        read(laptop.options, refresh).pipe(
          Effect.map(({ limits }) => limits.map((account) => account.checking)),
        );

      assert.deepEqual(yield* checking(false), [false]);
      assert.deepEqual(yield* checking(true), [true]);
      assert.deepEqual(yield* checking(true), [true]);

      yield* agent.ReportLimits({ homes: [reading("shared", 64)] }, asMachine);
      assert.deepEqual(yield* checking(false), [false]);

      yield* agents.disconnect(machineId);
      const sent = yield* Stream.runCollect(commands);
      assert.deepEqual(
        sent.map(({ _tag }) => _tag),
        ["Configure", "RefreshLimits"],
      );
    }),
  ),
);

test(
  "a limit gets a prediction only from a recent reading, while its check succeeds and its window lasts",
  liveEffect(() =>
    Effect.gen(function* () {
      const { laptop, read, agent, asMachine, agents, machineId, sql } = yield* twoMacs;
      yield* agents.connect({ machineId, capabilities }).pipe(Effect.asVoid);
      const now = yield* DateTime.now;
      const report = (home: HomeLimits) => agent.ReportLimits({ homes: [home] }, asMachine);

      const paces = read(laptop.options).pipe(
        Effect.map(({ limits }) =>
          limits.flatMap(({ windows }) => windows.map(({ pace }) => pace)),
        ),
      );

      yield* report(reading("shared", 30, DateTime.add(now, { hours: 84 })));
      assert.match(yield* paces, [{ runsOutAt: null }]);

      yield* sql`update machines set limits_json=regexp_replace(limits_json,'"readAt":"[^"]+"',${`"readAt":"${DateTime.formatIso(DateTime.subtract(now, { minutes: 21 }))}"`})`;
      assert.deepEqual(yield* paces, [null]);

      yield* report(reading("shared", 30, DateTime.add(now, { hours: 84 })));
      yield* report(HomeLimits.cases.Failed.make({ tool: "codex", home: "/pond/.codex" }));
      assert.deepEqual(yield* paces, [null]);

      yield* report(reading("shared", 30, DateTime.subtract(now, { minutes: 1 })));
      assert.deepEqual(yield* paces, [null]);
    }),
  ),
);

test(
  "a Mac's menu gets the last day's resets of its owner's longer limits, one for each time an account reset",
  liveEffect(() =>
    Effect.gen(function* () {
      const { laptop, stranger, read, agent, asMachine, machines, now, sql } = yield* twoMacs;
      const hours = (count: number) => DateTime.add(now, { hours: count });
      const day = 24 * 60;

      const report = (percents: readonly number[], resetsIn: readonly number[]) =>
        agent.ReportLimits(
          {
            homes: [
              {
                ...reading("weekly", 0),
                windows: [
                  { minutes: 7 * day, name: null },
                  { minutes: 7 * day, name: "Fable" },
                  { minutes: null, name: "Month" },
                  { minutes: day - 1, name: null },
                ].map((window, index) => ({
                  ...window,
                  usedPercent: percents[index] ?? 0,
                  resetsAt: hours(resetsIn[index] ?? 1),
                })),
              },
            ],
          },
          asMachine,
        );

      const resets = (options = laptop.options) =>
        read(options).pipe(Effect.map((answer) => answer.resets));

      yield* report([80, 70, 60, 90], [72, 72, 72, 5]);
      assert.deepEqual(yield* resets(), []);

      yield* sql`update limit_readings set reading_json=jsonb_set(reading_json::jsonb,'{readAt}',
        to_jsonb(${DateTime.formatIso(hours(-1))}::text))::text`;
      yield* report([0, 0, 60, 0], [167, 166, 72, 23]);
      const [both, ...others] = yield* resets();

      assert.deepEqual(others, []);
      assert.match(both, {
        tool: "codex",
        kind: "early",
        everyLimit: false,
        nextResetAt: hours(166),
      });
      assert.deepEqual(both?.limits, ["Week", "Fable"]);
      assert.deepEqual(yield* resets(stranger.options), []);

      yield* sql`update limit_resets set kind='scheduled' where name is null`;
      assert.match(yield* resets(), [{ kind: "unknown", limits: ["Week", "Fable"] }]);

      const sessions = (enabled: boolean) =>
        machines.setFeature({ machineId: laptop.id, feature: "sessions", enabled });

      yield* sessions(false);
      assert.deepEqual(yield* resets(), []);
      yield* sessions(true);
      assert.equal((yield* resets()).length, 1);

      yield* sql`update limit_resets set last_read_at=last_read_at-interval '1 day',
        noticed_at=noticed_at-interval '1 day'`;
      assert.deepEqual(yield* resets(), []);
    }),
  ),
);

test(
  "reset numbers follow the accounts visible in each provider's menu",
  liveEffect(() =>
    Effect.gen(function* () {
      const { laptop, read, agent, asMachine, now } = yield* twoMacs;

      const report = (usedPercent: number, checkedAt: DateTime.Utc) =>
        agent.ReportLimits(
          {
            homes: [
              { ...reading("credits", 0), home: "/credits", windows: [] },
              { ...reading("first@example.test", 40), checkedAt },
              { ...reading("second@example.test", usedPercent), home: "/second", checkedAt },
              { ...reading("first@example.test", usedPercent), tool: "claude-code", checkedAt },
            ],
          },
          asMachine,
        );

      yield* report(80, DateTime.subtract(now, { hours: 1 }));
      yield* report(0, now);
      const menu = yield* read(laptop.options);
      assert.deepEqual(
        menu.limits.map(({ tool }) => tool),
        ["codex", "codex", "claude-code"],
      );
      assert.equal(menu.resets.length, 2);
      assert.equal(menu.resets.find(({ tool }) => tool === "codex")?.accountNumber, 2);
      assert.equal(
        menu.resets.find(({ tool }) => tool === "claude-code")?.accountNumber,
        undefined,
      );
      assert(!JSON.stringify(menu).includes("@example.test"));
    }),
  ),
);

test(
  "accounts stay in the same order while one of them is checked",
  liveEffect(() =>
    Effect.gen(function* () {
      const { laptop, read, agent, asMachine, sql } = yield* twoMacs;
      const homes = [reading("pond", 10), { ...reading("bog", 20), home: "/bog/.codex" }];

      const unchanged = homes.map(({ tool, home }) =>
        HomeLimits.cases.Unchanged.make({ tool, home }),
      );

      yield* agent.ReportLimits({ homes }, asMachine);
      yield* sql`update machines set limits_json=regexp_replace(limits_json,'"triedAt":"\\d{4}','"triedAt":"2020')`;
      assert.match(yield* agent.ReportLimits({ homes: unchanged }, asMachine), {
        _tag: "Read",
        home: 0,
      });

      const { limits } = yield* read(laptop.options);
      assert.match(limits, [
        { checking: false, windows: [{ usedPercent: 10 }] },
        { checking: false, windows: [{ usedPercent: 20 }] },
      ]);
    }),
  ),
);
