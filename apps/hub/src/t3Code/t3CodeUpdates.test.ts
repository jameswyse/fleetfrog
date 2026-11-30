import { DateTime, Deferred, Effect, Fiber, Layer, Stream, SubscriptionRef } from "effect";
import { TestClock } from "effect/testing";
import { assert, describe, test } from "ubqtest";

import { T3CodeNotUpdatable } from "@fleetfrog/protocol/dashboard/rpcs";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { supportedT3CodeSchema } from "@fleetfrog/protocol/domain/t3Code";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { AgentSessions } from "../agents/agentSessions.ts";
import { TestAgentSessions } from "../agents/testAgentSessions.ts";
import { MachineStore } from "../machines/machineStore.ts";
import { T3CodeReleaseFeed } from "./t3CodeReleaseFeed.ts";
import { T3CodeUpdates } from "./t3CodeUpdates.ts";

import type { T3CodeStatus } from "@fleetfrog/protocol/domain/t3Code";

const mini = MachineId.make("bbbbbbbb-0000-4000-8000-000000000000");
const latest = "0.0.46-nightly.20261012.3021";
const outdated = "0.0.46-nightly.20261007.2787";

const TestUpdates = T3CodeUpdates.layer.pipe(
  Layer.provideMerge(T3CodeReleaseFeed.fixed({ stable: null, nightly: latest, preview: null })),
  Layer.provideMerge(TestAgentSessions),
);

function t3Code(server: {
  readonly version: string;
  readonly serviceManaged: boolean;
  readonly startedAt: DateTime.Utc;
}) {
  return {
    database: "/Users/dev/.t3/userdata/statev2.sqlite",
    reading: {
      _tag: "Read",
      schema: supportedT3CodeSchema,
      projects: [],
      threads: [],
      threadCount: 0,
      unreadRecords: 0,
    },
    server: { ...server, port: 3773 },
    providers: [],
  } satisfies T3CodeStatus;
}

const earlier = DateTime.now.pipe(Effect.map(DateTime.subtract({ hours: 1 })));

const connectMini = Effect.fnUntraced(function* (
  serviceManaged: boolean,
  updatesT3CodeApp: boolean,
) {
  const machines = yield* MachineStore;
  const sessions = yield* AgentSessions;

  yield* machines.create({
    id: mini,
    tokenHash: "hash",
    info: {
      hostname: "mini",
      prettyName: null,
      platform: "darwin",
      homeDirectory: "/Users/dev",
      agentVersion: "0.9.0",
      agentRuntime: "rust",
      githubCli: { _tag: "Unavailable", reason: "" },
      system: null,
    },
    discoveryRoots: [],
    pairedAt: DateTime.makeUnsafe("2026-09-26T00:00:00.000Z"),
  });
  yield* machines.recordT3Code({
    machineId: mini,
    status: t3Code({ version: outdated, serviceManaged, startedAt: yield* earlier }),
  });

  return yield* sessions.connect({
    machineId: mini,
    capabilities: {
      actions: [],
      allowedTiers: ["t3code"],
      policyReadable: true,
      createsFolders: true,
      updatesItself: true,
      updatesT3Code: true,
      updatesT3CodeApp,
    },
  });
});

describe("T3CodeUpdates", () => {
  test(
    "sends the newest release once and waits for a scan that shows it running",
    testEffect(() =>
      Effect.gen(function* () {
        const updates = yield* T3CodeUpdates;
        const commands = yield* connectMini(true, true);

        yield* updates.start(mini);

        const second = yield* Effect.flip(updates.start(mini));
        const sent = yield* commands.pipe(Stream.take(2), Stream.runCollect);

        assert.deepEqual(
          sent.map((command) => command._tag),
          ["Configure", "UpdateT3Code"],
        );
        assert.match(sent[1], { version: latest });
        assert.deepEqual(second, new T3CodeNotUpdatable({ machineId: mini }));

        yield* updates.finish({ machineId: mini, version: latest, outcome: { _tag: "Updated" } });

        assert.equal((yield* SubscriptionRef.get(updates.updates)).get(mini)?._tag, "Updating");

        yield* updates.reported({
          machineId: mini,
          status: t3Code({ version: latest, serviceManaged: true, startedAt: yield* DateTime.now }),
        });

        assert.equal((yield* SubscriptionRef.get(updates.updates)).has(mini), false);
      }).pipe(Effect.scoped, Effect.provide(TestUpdates)),
    ),
  );

  test(
    "follows the version a desktop app reports installing instead of the one asked for",
    testEffect(() =>
      Effect.gen(function* () {
        const updates = yield* T3CodeUpdates;
        const offered = "0.0.46-nightly.20261011.2980";

        yield* connectMini(false, true).pipe(Effect.asVoid);
        yield* updates.start(mini);
        yield* updates.finish({ machineId: mini, version: offered, outcome: { _tag: "Updated" } });

        assert.match((yield* SubscriptionRef.get(updates.updates)).get(mini), {
          _tag: "Updating",
          version: offered,
        });

        yield* updates.reported({
          machineId: mini,
          status: t3Code({
            version: offered,
            serviceManaged: false,
            startedAt: DateTime.add(yield* DateTime.now, { seconds: 1 }),
          }),
        });

        assert.equal((yield* SubscriptionRef.get(updates.updates)).has(mini), false);
      }).pipe(Effect.scoped, Effect.provide(TestUpdates)),
    ),
  );

  test(
    "clears an update whose relaunch was scanned before the agent reported it",
    testEffect(() =>
      Effect.gen(function* () {
        const updates = yield* T3CodeUpdates;
        const machines = yield* MachineStore;
        const offered = "0.0.46-nightly.20261011.2980";

        yield* connectMini(false, true).pipe(Effect.asVoid);
        yield* updates.start(mini);

        const relaunched = t3Code({
          version: offered,
          serviceManaged: false,
          startedAt: DateTime.add(yield* DateTime.now, { seconds: 1 }),
        });

        yield* machines.recordT3Code({ machineId: mini, status: relaunched });
        yield* updates.reported({ machineId: mini, status: relaunched });

        assert.equal((yield* SubscriptionRef.get(updates.updates)).get(mini)?._tag, "Failed");

        yield* updates.finish({ machineId: mini, version: offered, outcome: { _tag: "Updated" } });

        assert.equal((yield* SubscriptionRef.get(updates.updates)).has(mini), false);
      }).pipe(Effect.scoped, Effect.provide(TestUpdates)),
    ),
  );

  test(
    "fails an update when T3 Code restarts on an older version",
    testEffect(() =>
      Effect.gen(function* () {
        const updates = yield* T3CodeUpdates;

        yield* connectMini(true, true).pipe(Effect.asVoid);
        yield* updates.start(mini);
        yield* updates.reported({
          machineId: mini,
          status: t3Code({ version: outdated, serviceManaged: true, startedAt: yield* earlier }),
        });

        assert.equal((yield* SubscriptionRef.get(updates.updates)).get(mini)?._tag, "Updating");

        yield* updates.reported({
          machineId: mini,
          status: t3Code({
            version: outdated,
            serviceManaged: true,
            startedAt: DateTime.add(yield* DateTime.now, { seconds: 1 }),
          }),
        });

        assert.deepEqual((yield* SubscriptionRef.get(updates.updates)).get(mini), {
          _tag: "Failed",
          version: latest,
          message: `T3 Code restarted on ${outdated} instead.`,
        });
      }).pipe(Effect.scoped, Effect.provide(TestUpdates)),
    ),
  );

  test(
    "fails an update that T3 Code never confirms within 35 minutes",
    testEffect(() =>
      Effect.gen(function* () {
        const updates = yield* T3CodeUpdates;

        yield* connectMini(true, true).pipe(Effect.asVoid);
        yield* updates.start(mini);
        yield* TestClock.adjust("34 minutes");

        assert.equal((yield* SubscriptionRef.get(updates.updates)).get(mini)?._tag, "Updating");

        yield* TestClock.adjust("2 minutes");

        assert.deepEqual((yield* SubscriptionRef.get(updates.updates)).get(mini), {
          _tag: "Failed",
          version: latest,
          message: "T3 Code didn't report the new version within 35 minutes.",
        });
      }).pipe(Effect.scoped, Effect.provide(TestUpdates)),
    ),
  );

  test(
    "publishes only the transitions that change an update",
    testEffect(() =>
      Effect.gen(function* () {
        const updates = yield* T3CodeUpdates;

        yield* connectMini(true, true).pipe(Effect.asVoid);

        const subscribed = yield* Deferred.make<void>();

        const published = yield* SubscriptionRef.changes(updates.updates).pipe(
          Stream.tap(() => Deferred.succeed(subscribed, undefined)),
          Stream.map((current) => current.get(mini)?._tag ?? "None"),
          Stream.take(4),
          Stream.runCollect,
          Effect.forkScoped,
        );

        yield* Deferred.await(subscribed);
        yield* updates.start(mini);
        yield* Effect.flip(updates.start(mini));
        yield* updates.finish({ machineId: mini, version: latest, outcome: { _tag: "Updated" } });
        yield* updates.reported({
          machineId: mini,
          status: t3Code({ version: outdated, serviceManaged: true, startedAt: yield* earlier }),
        });
        yield* TestClock.adjust("2 minutes");
        yield* updates.connected(mini);
        yield* updates.finish({
          machineId: mini,
          version: latest,
          outcome: {
            _tag: "Failed",
            message: "The agent reconnected before T3 Code's update finished.",
          },
        });
        yield* updates.reported({
          machineId: mini,
          status: t3Code({ version: latest, serviceManaged: true, startedAt: yield* DateTime.now }),
        });

        assert.deepEqual(yield* Fiber.join(published), ["None", "Updating", "Failed", "None"]);
      }).pipe(Effect.scoped, Effect.provide(TestUpdates)),
    ),
  );

  test(
    "refuses a desktop app when the agent can't update one",
    testEffect(() =>
      Effect.gen(function* () {
        const updates = yield* T3CodeUpdates;

        yield* connectMini(false, false).pipe(Effect.asVoid);

        const refused = yield* Effect.flip(updates.start(mini));

        assert.deepEqual(refused, new T3CodeNotUpdatable({ machineId: mini }));
        assert.equal((yield* SubscriptionRef.get(updates.updates)).size, 0);
      }).pipe(Effect.scoped, Effect.provide(TestUpdates)),
    ),
  );
});
