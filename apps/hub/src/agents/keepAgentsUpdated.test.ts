import { randomUUID } from "node:crypto";

import { NodeFileSystem } from "@effect/platform-node";
import { DateTime, Effect, Exit, FileSystem, Layer, Scope } from "effect";
import { FetchHttpClient } from "effect/http";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { assert, describe, test } from "ubqtest";

import { fleetFrog } from "@fleetfrog/protocol/domain/activity";
import { agentsToUpdate } from "@fleetfrog/protocol/domain/agentUpdate";
import { defaultAutomationSettings } from "@fleetfrog/protocol/domain/automation";
import { buildFleet } from "@fleetfrog/protocol/domain/buildFleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { laptop, testFleet, testMachine } from "@fleetfrog/protocol/domain/testFleet";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { ActivityStore } from "../activity/activityStore.ts";
import { machineAnswers } from "../alerts/machineConditions.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { demoMachines } from "../demo/demoFleetData.ts";
import { machineInfo } from "../demo/demoWorld.ts";
import { hubVersion, releaseBuild } from "../hubBuild.ts";
import { HubServices } from "../hubServices.ts";
import { MachineStore } from "../machines/machineStore.ts";
import { mobileFleet } from "../mobile/mobileFleet.ts";
import { AutomationStore } from "../settings/automationStore.ts";
import { testHubConfig } from "../testHubConfig.ts";
import { AgentSessions } from "./agentSessions.ts";
import { AgentUpdates } from "./agentUpdates.ts";
import { nextToUpdate, updateNextAgent } from "./keepAgentsUpdated.ts";

import type { AgentCapabilities } from "@fleetfrog/protocol/domain/action";
import type { AgentUpdate } from "@fleetfrog/protocol/domain/agentUpdate";

const capabilities: AgentCapabilities = {
  allowedTiers: ["update"],
  policyReadable: true,
  updatesItself: true,
};

const now = DateTime.makeUnsafe("2026-12-01T12:00:00Z");
const minutesAgo = (minutes: number) => DateTime.subtract(now, { minutes });

const failure = (failures: number, minutes: number): AgentUpdate => ({
  _tag: "Failed",
  version: "0.1.0",
  failures,
  message: "Could not download it.",
  at: minutesAgo(minutes),
});

function isNext(
  {
    connectedFor = 5,
    allowed = true,
    update = null,
  }: { connectedFor?: number; allowed?: boolean; update?: AgentUpdate | null },
  { updateAgents = true, busy = [] }: { updateAgents?: boolean; busy?: Array<string> } = {},
) {
  const fleet = buildFleet({
    ...testFleet([
      {
        ...testMachine(laptop),
        connection: {
          _tag: "Online",
          since: minutesAgo(connectedFor),
          capabilities: { ...capabilities, allowedTiers: allowed ? ["update"] : ["git"] },
        },
        update,
      },
      [],
    ]),
    automation: { ...defaultAutomationSettings, updateAgents },
  });

  return nextToUpdate(fleet, new Set(busy), now)?.id === laptop;
}

describe("nextToUpdate", () => {
  test("asks only when the setting is on and the machine allows updates", () => {
    assert.equal(isNext({}), true);
    assert.equal(isNext({}, { updateAgents: false }), false);
    assert.equal(isNext({ allowed: false }), false);
  });

  test("leaves a machine that only just connected or has an action to finish", () => {
    assert.equal(isNext({ connectedFor: 1 }), false);
    assert.equal(isNext({}, { busy: [laptop] }), false);
  });

  test("tries a failed update again after half an hour, three times in all", () => {
    assert.equal(isNext({ update: failure(1, 29) }), false);
    assert.equal(isNext({ update: failure(1, 30) }), true);
    assert.equal(isNext({ update: failure(2, 30) }), true);
    assert.equal(isNext({ update: failure(3, 600) }), false);
  });
});

const setUp = Effect.gen(function* () {
  const machines = yield* MachineStore;
  const sessions = yield* AgentSessions;
  const updates = yield* AgentUpdates;
  const feed = yield* FleetFeed;
  const sql = yield* SqlClient.SqlClient;
  const [spec] = demoMachines;
  assert(spec);

  yield* sql`delete from machines`;
  yield* AutomationStore.use((automation) => automation.update({ updateAgents: true }));

  const agent = Effect.fnUntraced(function* (order: number) {
    const id = MachineId.make(randomUUID());
    const pairedAt = DateTime.add(now, { minutes: order });

    yield* machines.create({
      id,
      owner: null,
      purpose: null,
      features: { repositories: true, sessions: true },
      tokenHash: id,
      info: machineInfo(spec, pairedAt, "0.0.1"),
      discoveryRoots: [],
      pairedAt,
    });

    let session = yield* Scope.make();

    const connect = Effect.fnUntraced(function* (agentVersion: string) {
      session = yield* Scope.make();
      yield* machines.recordConnection({
        machineId: id,
        info: machineInfo(spec, pairedAt, agentVersion),
      });
      yield* updates.connected({ machineId: id, agentVersion });
      yield* sessions
        .connect({ machineId: id, capabilities })
        .pipe(Scope.provide(session), Effect.asVoid);
      yield* feed.invalidate;
    });

    yield* connect("0.0.1");

    return {
      id,
      comeBack: connect,
      leave: Effect.suspend(() => Scope.close(session, Exit.void)).pipe(
        Effect.andThen(feed.invalidate),
      ),
      update: Effect.map(machines.find(id), ({ update }) => update?._tag ?? null),
    };
  });

  const agents = yield* Effect.all([agent(0), agent(1), agent(2)]);

  const pass = (minutes: number) =>
    Effect.gen(function* () {
      for (let half = 0; half < minutes * 2; half += 1) {
        yield* TestClock.adjust("30 seconds");
        yield* Effect.forEach(agents, ({ id }) => sessions.heartbeat(id));
        yield* updateNextAgent;
      }

      return yield* Effect.forEach(agents, ({ update }) => update);
    });

  return { agents, pass, targetVersion: updates.targetVersion };
});

const hub = HubServices.pipe(Layer.provide(testHubConfig({ demo: true })));

test(
  "updates one agent at a time, and waits for one that doesn't come back",
  testEffect(() =>
    Effect.gen(function* () {
      const { agents, pass, targetVersion } = yield* setUp;
      const [first, second] = agents;

      assert.deepEqual(yield* pass(3), ["Updating", null, null]);

      yield* first.leave;
      yield* first.comeBack(targetVersion);
      assert.deepEqual(yield* pass(1), ["Updating", null, null]);
      assert.deepEqual(yield* pass(2), [null, "Updating", null]);

      yield* second.leave;
      assert.deepEqual(yield* pass(12), [null, "Missing", null]);

      yield* second.comeBack(targetVersion);
      assert.deepEqual(yield* pass(3), [null, null, "Updating"]);

      const { entries } = yield* ActivityStore.use((activity) =>
        activity.activity({
          reader: { userId: null, role: "admin" },
          filter: {
            machineIds: agents.map(({ id }) => id),
            repositoryKeys: [],
            outcomes: [],
            kinds: ["Machines"],
            userIds: [],
          },
          limit: 10,
        }),
      );

      const started = entries.map((entry) => {
        assert(entry._tag === "Event");

        return { event: entry.event._tag, by: entry.by };
      });

      assert.deepEqual(
        started,
        agents.map(() => ({ event: "AgentUpdateStarted" as const, by: fleetFrog })),
      );
    }).pipe(Effect.provide(hub)),
  ),
);

test(
  "waits for the release before asking an agent to update",
  testEffect(() =>
    Effect.gen(function* () {
      const dataDirectory = yield* FileSystem.FileSystem.use((fs) => fs.makeTempDirectoryScoped());
      let requests = 0;
      let files: string[] | null = null;

      const releases = Layer.succeed(FetchHttpClient.Fetch, (url) => {
        if (
          !(url instanceof URL) ||
          url.href !==
            `https://api.github.com/repos/jameswyse/fleetfrog/releases/tags/v${hubVersion}`
        ) {
          return Promise.resolve(new Response(null, { status: 404 }));
        }

        requests++;

        return Promise.resolve(
          files !== null
            ? Response.json({
                tag_name: `v${hubVersion}`,
                draft: false,
                assets: files.map((name) => ({ name, state: "uploaded", size: 1 })),
              })
            : new Response(null, { status: 404 }),
        );
      });

      const scenario = Effect.gen(function* () {
        const { pass, agents } = yield* setUp;
        const feed = yield* FleetFeed;
        const mobile = mobileFleet({ owner: UserId.make(randomUUID()), role: "admin" });
        assert.deepEqual(yield* pass(3), [null, null, null]);
        assert.equal(
          (yield* mobile).machines.some((machine) => machine.outdated),
          false,
        );
        assert.equal(requests, 2);
        assert.deepEqual(agentsToUpdate(yield* feed.current("admin")), []);
        files = [
          "SHA256SUMS",
          "SHA256SUMS.sig",
          "SHA256SUMS.ml-dsa-87.sig",
          "fleetfrog-linux-aarch64",
          "fleetfrog-linux-x86_64",
          "fleetfrog-windows-aarch64.exe",
          "fleetfrog-windows-x86_64.exe",
        ];
        assert.deepEqual(yield* pass(2), [null, null, null]);
        files.push("fleetfrog-macos-aarch64");
        assert.deepEqual(yield* pass(2), ["Updating", null, null]);
        assert.equal(agentsToUpdate(yield* feed.current("admin")).length, 2);
        assert.equal(
          (yield* mobile).machines.every((machine) => machine.outdated),
          true,
        );
        yield* agents[0].leave;
        yield* agents[0].comeBack(hubVersion);
        assert.deepEqual(yield* pass(3), [null, "Updating", null]);
        assert.equal(requests, 4);
      });

      yield* scenario.pipe(
        Effect.provide(
          HubServices.pipe(
            Layer.provide([
              testHubConfig({ demo: true, checkForReleases: true, dataDirectory }),
              releases,
            ]),
          ),
        ),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
  ),
);

test(
  "an unreachable release check preserves the build's update retries and alerts",
  testEffect(() =>
    Effect.gen(function* () {
      const dataDirectory = yield* FileSystem.FileSystem.use((fs) => fs.makeTempDirectoryScoped());

      const releases = Layer.succeed(FetchHttpClient.Fetch, () =>
        Promise.reject(new TypeError("fetch failed")),
      );

      yield* Effect.gen(function* () {
        const { agents, pass, targetVersion } = yield* setUp;
        const [first, second, third] = agents;
        const updates = yield* AgentUpdates;
        const feed = yield* FleetFeed;
        yield* second.leave;
        yield* third.leave;

        assert.deepEqual(yield* pass(3), ["Updating", null, null]);

        for (const attempt of [1, 2, 3]) {
          yield* updates.fail({
            machineId: first.id,
            version: targetVersion,
            message: `There is no FleetFrog ${targetVersion} release on GitHub.`,
          });
          yield* feed.invalidate;

          const fleet = yield* feed.current("admin");
          const machine = fleet.machines.find(({ id }) => id === first.id);
          assert.match(machine?.update, { _tag: "Failed", failures: releaseBuild ? attempt : 0 });

          const alerts = machineAnswers(fleet, {
            now: yield* DateTime.now,
            hubStartedAt: DateTime.makeUnsafe(0),
            tailscaleCurrent: false,
            diskGrowth: new Map(),
          });

          const alert = alerts.find(
            ({ condition, subject }) => condition === "agent-update-failed" && subject === first.id,
          );

          const exhausted = releaseBuild && attempt === 3;
          assert.equal(alert?.state, exhausted ? "holds" : "unknown");
          assert.deepEqual(yield* pass(30), [exhausted ? "Failed" : "Updating", null, null]);
        }
      }).pipe(
        Effect.provide(
          HubServices.pipe(
            Layer.provide([
              testHubConfig({ demo: true, checkForReleases: true, dataDirectory }),
              releases,
            ]),
          ),
        ),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
  ),
);
