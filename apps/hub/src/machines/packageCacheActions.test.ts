import { DateTime, Effect, Fiber, Layer, PubSub, SubscriptionRef } from "effect";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { buildFleet } from "@fleetfrog/protocol/domain/buildFleet";
import { laptop, testFleet, testMachine } from "@fleetfrog/protocol/domain/testFleet";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { AuditLog } from "../activity/auditLog.ts";
import { AgentSessions, type OnlineAgent } from "../agents/agentSessions.ts";
import { makeAgentQueries } from "../agents/makeAgentQueries.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { PackageCacheActions } from "./packageCacheActions.ts";
import { PackageCacheQueries } from "./packageCaches.ts";

import type { AgentSettingsResult } from "@fleetfrog/protocol/domain/agentSettings";

const setup = Effect.fnUntraced(function* () {
  const owner = UserId.make("45c6a138-eee9-4322-a4bd-b2ca28531175");

  const session: OnlineAgent = {
    since: yield* DateTime.now,
    lastHeartbeatAt: 0,
    sessionId: "session",
    capabilities: {
      allowedTiers: ["cleanup"],
      policyReadable: true,
      updatesItself: false,
      cleansPackageCaches: true,
    },
  };

  const online = yield* SubscriptionRef.make(new Map([[laptop, session]]));
  const commands: string[] = [];
  let requestId = "";
  const fleet = buildFleet(testFleet([testMachine(laptop), []]));

  const services = Layer.mergeAll(
    Layer.mock(FleetFeed, { current: () => Effect.succeed(fleet) }),
    Layer.mock(AuditLog, {
      changes: yield* PubSub.sliding<void>(1),
      person: () => Effect.succeed(null),
      record: () => Effect.void,
    }),
    Layer.mock(AgentSessions, {
      settings: makeAgentQueries<AgentSettingsResult | null>({
        timeout: "1 second",
        unanswered: () => null,
      }),
      online: SubscriptionRef.get(online),
      changes: SubscriptionRef.changes(online),
      send: (_, command) =>
        Effect.sync(() => {
          commands.push(command._tag);

          if (command._tag === "MeasurePackageCaches") {
            requestId = command.requestId;
          }

          return session.sessionId;
        }),
    }),
  );

  const context = yield* Layer.build(PackageCacheActions.layer.pipe(Layer.provide(services)));

  const read = (client: string) =>
    PackageCacheActions.use((caches) => caches.measureForClient(laptop, owner, client)).pipe(
      Effect.provide(context),
      Effect.forkScoped,
    );

  const dashboard = () =>
    PackageCacheActions.use((caches) => caches.measure(laptop, owner)).pipe(
      Effect.provide(context),
      Effect.forkScoped,
    );

  const reply = () =>
    PackageCacheQueries.use((queries) =>
      queries.answer({
        machineId: laptop,
        requestId,
        value: { _tag: "Measured", caches: [] },
      }),
    ).pipe(Effect.provide(context));

  const clean = PackageCacheActions.use((caches) =>
    caches.run(
      {
        machine: laptop,
        sessionId: session.sessionId,
        cache: {
          tool: "go",
          version: "go1.26",
          path: "/cache/go-build",
          otherPaths: [],
          bytes: 4096,
          stamp: "a".repeat(64),
        },
      },
      owner,
    ),
  ).pipe(Effect.provide(context), Effect.forkScoped);

  return {
    commands,
    read,
    dashboard,
    reply,
    clean,
    disconnect: SubscriptionRef.set(online, new Map()),
  };
});

test(
  "a second client keeps the scan alive until both stop asking, then a new call starts over",
  testEffect(() =>
    Effect.gen(function* () {
      const { commands, read } = yield* setup();
      const first = yield* read("first");
      yield* TestClock.adjust("4 minutes");
      assert.equal((yield* Fiber.join(first))._tag, "Measuring");
      const second = yield* read("second");
      yield* TestClock.adjust("4 minutes");
      assert.equal((yield* Fiber.join(second))._tag, "Measuring");
      assert.deepEqual(commands, ["MeasurePackageCaches"]);
      yield* TestClock.adjust("1 minute");
      assert.deepEqual(commands, ["MeasurePackageCaches", "StopMeasuringPackageCaches"]);
      yield* read("first");
      yield* TestClock.adjust("4 seconds");
      assert.deepEqual(commands, [
        "MeasurePackageCaches",
        "StopMeasuringPackageCaches",
        "MeasurePackageCaches",
      ]);
    }),
  ),
);

test(
  "a disconnected machine stops a client scan immediately",
  testEffect(() =>
    Effect.gen(function* () {
      const { commands, read, disconnect } = yield* setup();
      const first = yield* read("first");
      yield* TestClock.adjust("1 second");
      yield* disconnect;
      yield* TestClock.adjust("1 second");
      assert.match(yield* Fiber.join(first), { _tag: "Failed", message: /disconnected/ });
      assert.deepEqual(commands, ["MeasurePackageCaches", "StopMeasuringPackageCaches"]);
    }),
  ),
);

test(
  "a dashboard and a client share a scan whichever starts first",
  testEffect(() =>
    Effect.gen(function* () {
      for (const first of ["client", "dashboard"]) {
        const { commands, read, dashboard, reply } = yield* setup();
        const one = yield* first === "client" ? read("first") : dashboard();
        yield* TestClock.adjust("1 second");
        const two = yield* first === "client" ? dashboard() : read("first");
        yield* TestClock.adjust("1 second");
        assert.deepEqual(commands, ["MeasurePackageCaches"]);
        yield* reply();
        assert.equal((yield* Fiber.join(one))._tag, "Measured");
        assert.equal((yield* Fiber.join(two))._tag, "Measured");
      }
    }),
  ),
);

test(
  "an uncollected measurement expires five minutes after the last request",
  testEffect(() =>
    Effect.gen(function* () {
      const { commands, read, reply } = yield* setup();
      const first = yield* read("first");
      yield* TestClock.adjust("4 seconds");
      assert.equal((yield* Fiber.join(first))._tag, "Measuring");
      yield* reply();
      yield* TestClock.adjust("6 minutes");
      const second = yield* read("first");
      yield* TestClock.adjust("4 seconds");
      assert.equal((yield* Fiber.join(second))._tag, "Measuring");
      assert.deepEqual(commands, ["MeasurePackageCaches", "MeasurePackageCaches"]);
    }),
  ),
);

test(
  "closing the last dashboard stops only a scan with no client waiting",
  testEffect(() =>
    Effect.gen(function* () {
      for (const shared of [true, false]) {
        const { commands, dashboard, read, reply } = yield* setup();
        const first = yield* dashboard();
        yield* TestClock.adjust("6 minutes");
        const second = yield* dashboard();
        yield* TestClock.adjust("1 second");
        yield* Fiber.interrupt(first);
        assert.deepEqual(commands, ["MeasurePackageCaches"]);
        const client = shared ? yield* read("first") : undefined;
        yield* TestClock.adjust("1 second");
        yield* Fiber.interrupt(second);

        if (client) {
          assert.deepEqual(commands, ["MeasurePackageCaches"]);
          yield* reply();
          assert.equal((yield* Fiber.join(client))._tag, "Measured");
        } else {
          assert.deepEqual(commands, ["MeasurePackageCaches", "StopMeasuringPackageCaches"]);
        }
      }
    }),
  ),
);

test(
  "an unanswered cleanup is unconfirmed after the agent deadline",
  testEffect(() =>
    Effect.gen(function* () {
      const { commands, clean } = yield* setup();
      const running = yield* clean;
      yield* TestClock.adjust("62 minutes");
      assert.deepEqual(commands, ["CleanPackageCache"]);
      assert.equal((yield* Fiber.join(running))._tag, "Unknown");
    }),
  ),
);
