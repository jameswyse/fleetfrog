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
  const fleet = buildFleet(testFleet([testMachine(laptop), []]));

  const services = Layer.mergeAll(
    Layer.mock(FleetFeed, { current: () => Effect.succeed(fleet) }),
    Layer.mock(AuditLog, { changes: yield* PubSub.sliding<void>(1) }),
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

  return { commands, read, disconnect: SubscriptionRef.set(online, new Map()) };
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
