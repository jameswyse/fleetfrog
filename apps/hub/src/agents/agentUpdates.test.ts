import { DateTime, Effect, Layer, Stream, SubscriptionRef } from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock } from "effect/testing";
import { assert, describe, test } from "ubqtest";

import { AgentNotUpdatable } from "@fleetfrog/protocol/dashboard/rpcs";
import { willRetryUpdate } from "@fleetfrog/protocol/domain/agentUpdate";
import { defaultAutomationSettings } from "@fleetfrog/protocol/domain/automation";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { ActivityStore } from "../activity/activityStore.ts";
import { MachineStore } from "../machines/machineStore.ts";
import { testHubConfig } from "../testHubConfig.ts";
import { AgentSessions } from "./agentSessions.ts";
import { AgentUpdates } from "./agentUpdates.ts";
import { FileTransfers } from "./fileTransfers.ts";
import { TestAgentSessions } from "./testAgentSessions.ts";

import type { AgentCapabilities } from "@fleetfrog/protocol/domain/action";
import type { MachineInfo } from "@fleetfrog/protocol/domain/machine";

const studio = MachineId.make("aaaaaaaa-0000-4000-8000-000000000000");

const TestUpdates = AgentUpdates.layer.pipe(
  Layer.provideMerge(testHubConfig()),
  Layer.provideMerge(Layer.mock(FileTransfers, { busy: Effect.sync(() => new Set<MachineId>()) })),
  Layer.provideMerge(ActivityStore.layer),
  Layer.provideMerge(TestAgentSessions),
);

const capabilities = (updatesItself: boolean) =>
  ({
    allowedTiers: ["update"],
    policyReadable: true,
    updatesItself,
  }) satisfies AgentCapabilities;

const info: MachineInfo = {
  hostname: "studio",
  prettyName: null,
  platform: "darwin",
  homeDirectory: "/Users/dev",
  agentVersion: "0.0.1",
  agentRuntime: "rust",
  githubCli: { _tag: "Unavailable", reason: "" },
  system: null,
};

const addStudio = MachineStore.use((machines) =>
  machines.create({
    owner: null,
    purpose: null,
    features: { repositories: true, sessions: true },
    id: studio,
    tokenHash: "hash",
    info,
    discoveryRoots: [],
    pairedAt: DateTime.makeUnsafe("2026-09-26T00:00:00.000Z"),
  }),
);

const connect = (updatesItself = true) =>
  AgentSessions.use((sessions) =>
    sessions.connect({ machineId: studio, capabilities: capabilities(updatesItself) }),
  );

const comeBack = Effect.fnUntraced(function* (agentVersion: string) {
  const machines = yield* MachineStore;
  const updates = yield* AgentUpdates;
  yield* machines.recordConnection({ machineId: studio, info: { ...info, agentVersion } });
  yield* updates.connected({ machineId: studio, agentVersion });
  yield* connect().pipe(Effect.asVoid);
});

const stayForAMinute = Effect.forEach(
  [15, 30, 45, 60],
  () =>
    TestClock.adjust("15 seconds").pipe(
      Effect.andThen(AgentSessions.use((sessions) => sessions.heartbeat(studio))),
    ),
  { discard: true },
);

const studioUpdate = MachineStore.use((machines) =>
  Effect.map(machines.find(studio), ({ update }) => update),
);

const start = { machineId: studio, automatic: false };

describe("AgentUpdates", () => {
  test(
    "a rollback stops automatic retries but the owner can try again",
    testEffect(() =>
      Effect.gen(function* () {
        const updates = yield* AgentUpdates;
        yield* addStudio;
        yield* connect().pipe(Effect.asVoid);

        for (const reportFirst of [false, true]) {
          yield* updates.start(start);

          const report = updates.fail({
            machineId: studio,
            version: updates.targetVersion,
            message: "Kept the previous agent.",
            rolledBack: true,
          });

          const reconnect = updates.connected({
            machineId: studio,
            agentVersion: info.agentVersion,
          });

          yield* reportFirst ? report : reconnect;
          yield* reportFirst ? reconnect : report;
          const update = yield* studioUpdate;
          assert.match(update, {
            _tag: "Failed",
            failures: 1,
            message: "Kept the previous agent.",
          });
          assert.equal(
            willRetryUpdate(update, { ...defaultAutomationSettings, updateAgents: true }),
            false,
          );
        }
      }).pipe(Effect.scoped, Effect.provide(TestUpdates)),
    ),
  );

  test(
    "sends the hub's version once and fails an agent that returns on its old one",
    testEffect(() =>
      Effect.gen(function* () {
        const updates = yield* AgentUpdates;
        yield* addStudio;
        const commands = yield* connect();

        yield* updates.start(start);

        const second = yield* Effect.flip(updates.start(start));
        const sent = yield* commands.pipe(Stream.take(2), Stream.runCollect);

        assert.deepEqual(
          sent.map((command) => command._tag),
          ["Configure", "Update"],
        );
        assert.match(sent[1], { version: updates.targetVersion });
        assert.deepEqual(second, new AgentNotUpdatable({ machineId: studio }));
        assert.match(yield* studioUpdate, { _tag: "Updating", failures: 0 });

        yield* updates.connected({ machineId: studio, agentVersion: "0.0.1" });

        const failed = {
          _tag: "Failed" as const,
          version: updates.targetVersion,
          failures: 1,
          message: "The agent reconnected on 0.0.1 before the update finished.",
        };

        assert.match(yield* studioUpdate, failed);

        yield* updates.connected({ machineId: studio, agentVersion: "0.0.1" });
        yield* updates.fail({
          machineId: studio,
          version: updates.targetVersion,
          message: failed.message,
        });

        assert.match(yield* studioUpdate, failed);

        yield* updates.connected({ machineId: studio, agentVersion: updates.targetVersion });

        assert.equal(yield* studioUpdate, null);
      }).pipe(Effect.scoped, Effect.provide(TestUpdates)),
    ),
  );

  test(
    "counts failures in a row while FleetFrog tries, and starts over when somebody asks",
    testEffect(() =>
      Effect.gen(function* () {
        const updates = yield* AgentUpdates;
        yield* addStudio;
        yield* connect().pipe(Effect.asVoid);

        const failOnce = updates.fail({
          machineId: studio,
          version: updates.targetVersion,
          message: "Could not download it.",
        });

        for (const failures of [1, 2]) {
          yield* updates.start({ machineId: studio, automatic: true });
          yield* failOnce;
          assert.match(yield* studioUpdate, { _tag: "Failed", failures });
        }

        yield* updates.start(start);
        yield* failOnce;

        assert.match(yield* studioUpdate, { _tag: "Failed", failures: 1 });
      }).pipe(Effect.scoped, Effect.provide(TestUpdates)),
    ),
  );

  test(
    "refuses an agent built from source",
    testEffect(() =>
      Effect.gen(function* () {
        const updates = yield* AgentUpdates;

        yield* addStudio;
        yield* connect(false).pipe(Effect.asVoid);

        const refused = yield* Effect.flip(updates.start(start));

        assert.deepEqual(refused, new AgentNotUpdatable({ machineId: studio }));
        assert.equal(yield* studioUpdate, null);
      }).pipe(Effect.scoped, Effect.provide(TestUpdates)),
    ),
  );

  test(
    "an agent that leaves to restart and stays away is missing until it has been back for two minutes",
    testEffect(() =>
      Effect.gen(function* () {
        const updates = yield* AgentUpdates;
        const { targetVersion } = updates;

        yield* addStudio;
        yield* connect().pipe(Effect.andThen(updates.start(start)), Effect.scoped);

        yield* TestClock.adjust("9 minutes");
        assert.equal(yield* updates.settle, false);
        assert.match(yield* studioUpdate, { _tag: "Updating" });

        yield* TestClock.adjust("1 minute");
        assert.equal(yield* updates.settle, true);
        assert.deepEqual(yield* studioUpdate, {
          _tag: "Missing",
          version: targetVersion,
          failures: 0,
        });

        yield* comeBack(targetVersion);
        yield* stayForAMinute;
        yield* updates.settle;
        assert.match(yield* studioUpdate, { _tag: "Missing" });

        yield* stayForAMinute;
        yield* updates.settle;
        assert.equal(yield* studioUpdate, null);
      }).pipe(Effect.scoped, Effect.provide(TestUpdates)),
    ),
  );

  test(
    "an agent that dies soon after it returns on the new version is missing too",
    testEffect(() =>
      Effect.gen(function* () {
        const updates = yield* AgentUpdates;

        yield* addStudio;
        yield* connect().pipe(Effect.andThen(updates.start(start)), Effect.scoped);
        yield* comeBack(updates.targetVersion).pipe(
          Effect.andThen(stayForAMinute),
          Effect.andThen(updates.settle),
          Effect.scoped,
        );
        assert.match(yield* studioUpdate, { _tag: "Updating" });

        yield* TestClock.adjust("10 minutes");
        yield* updates.settle;
        assert.match(yield* studioUpdate, { _tag: "Missing" });
      }).pipe(Effect.scoped, Effect.provide(TestUpdates)),
    ),
  );

  test(
    "an agent that keeps crashing on the new version is missing after an hour",
    testEffect(() =>
      Effect.gen(function* () {
        const updates = yield* AgentUpdates;

        yield* addStudio;
        yield* connect().pipe(Effect.andThen(updates.start(start)), Effect.scoped);

        for (let minute = 0; minute < 61; minute += 1) {
          yield* comeBack(updates.targetVersion).pipe(
            Effect.andThen(TestClock.adjust("30 seconds")),
            Effect.scoped,
          );
          yield* TestClock.adjust("30 seconds");
          yield* updates.settle;
        }

        assert.match(yield* studioUpdate, { _tag: "Missing" });
      }).pipe(Effect.scoped, Effect.provide(TestUpdates)),
    ),
  );

  test(
    "an agent that goes silent before two minutes have passed hasn't settled",
    testEffect(() =>
      Effect.gen(function* () {
        const updates = yield* AgentUpdates;

        yield* addStudio;
        yield* connect().pipe(Effect.andThen(updates.start(start)), Effect.scoped);
        yield* comeBack(updates.targetVersion);
        yield* stayForAMinute;
        yield* TestClock.adjust("15 seconds");
        yield* AgentSessions.use((sessions) => sessions.heartbeat(studio));
        yield* TestClock.adjust("15 seconds");
        yield* AgentSessions.use((sessions) => sessions.heartbeat(studio));
        yield* TestClock.adjust("30 seconds");
        yield* updates.settle;

        assert.match(yield* studioUpdate, { _tag: "Updating" });
      }).pipe(Effect.scoped, Effect.provide(TestUpdates)),
    ),
  );

  test(
    "a missing agent that returns after the hub got another version starts afresh",
    testEffect(() =>
      Effect.gen(function* () {
        const updates = yield* AgentUpdates;

        yield* addStudio;
        yield* MachineStore.use((machines) =>
          machines.changeAgentUpdate(studio, () => ({
            _tag: "Missing",
            version: "0.0.2",
            failures: 2,
          })),
        );

        yield* updates.connected({ machineId: studio, agentVersion: "0.0.1" });
        assert.equal(yield* studioUpdate, null);
      }).pipe(Effect.scoped, Effect.provide(TestUpdates)),
    ),
  );

  test(
    "gives an agent time to return after the hub itself was down",
    testEffect(() =>
      Effect.gen(function* () {
        yield* addStudio;
        yield* connect().pipe(
          Effect.andThen(AgentUpdates.use((updates) => updates.start(start))),
          Effect.scoped,
        );
        yield* TestClock.adjust("1 day");

        yield* Effect.gen(function* () {
          const restarted = yield* AgentUpdates;

          assert.equal(yield* restarted.settle, false);
          assert.match(yield* studioUpdate, { _tag: "Updating" });

          yield* restarted.connected({ machineId: studio, agentVersion: "0.0.1" });
          assert.match(yield* studioUpdate, { _tag: "Failed", failures: 1 });
        }).pipe(Effect.provide(AgentUpdates.layer, { local: true }));
      }).pipe(Effect.scoped, Effect.provide(TestUpdates)),
    ),
  );

  test(
    "a restart clears exhausted retries for an unpublished version but keeps a rollback",
    testEffect(() =>
      Effect.gen(function* () {
        const machines = yield* MachineStore;
        const { targetVersion } = yield* AgentUpdates;
        yield* addStudio;

        const restart = AgentUpdates.pipe(
          Effect.provide(
            AgentUpdates.layer.pipe(Layer.provide(testHubConfig({ checkForReleases: true }))),
            { local: true },
          ),
          Effect.provideService(FetchHttpClient.Fetch, () =>
            Promise.resolve(new Response(null, { status: 404 })),
          ),
        );

        for (const [message, rolledBack, keep] of [
          [`There is no FleetFrog ${targetVersion} release on GitHub.`, false, false],
          [
            `FleetFrog ${targetVersion} has no SHA256SUMS.sig, so the release's signature didn't check out and it wasn't installed.`,
            false,
            false,
          ],
          [`FleetFrog ${targetVersion} has no fleetfrog-macos-aarch64 to download.`, false, false],
          [`There is no FleetFrog ${targetVersion} release on GitHub.`, true, true],
          ["The signature didn't check out.", false, true],
        ] as const) {
          yield* machines.changeAgentUpdate(studio, () => ({
            _tag: "Failed",
            version: targetVersion,
            message,
            at: DateTime.makeUnsafe(0),
            failures: 3,
            rolledBack,
          }));
          yield* restart;
          assert.equal((yield* studioUpdate)?._tag ?? null, keep ? "Failed" : null);
        }

        const updates = yield* restart;
        yield* SubscriptionRef.set(updates.release, "unknown");
        yield* updates.fail({
          machineId: studio,
          version: targetVersion,
          message: `There is no FleetFrog ${targetVersion} release on GitHub.`,
        });
        assert.equal(
          willRetryUpdate(yield* studioUpdate, {
            ...defaultAutomationSettings,
            updateAgents: true,
          }),
          true,
        );
      }).pipe(Effect.provide(TestUpdates)),
    ),
  );

  test(
    "forgets a failed update to a version the hub no longer runs",
    testEffect(() =>
      Effect.gen(function* () {
        yield* addStudio;
        yield* AgentUpdates.use((updates) =>
          updates.fail({ machineId: studio, version: "0.0.2", message: "Could not download it." }),
        );
        assert.match(yield* studioUpdate, { _tag: "Failed" });

        yield* AgentUpdates.pipe(Effect.provide(AgentUpdates.layer, { local: true }));

        assert.equal(yield* studioUpdate, null);
      }).pipe(Effect.scoped, Effect.provide(TestUpdates)),
    ),
  );
});
