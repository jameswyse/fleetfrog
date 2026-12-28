import { Effect, Fiber, SubscriptionRef } from "effect";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { testBoat } from "./boat/testBoat.ts";
import { testExeDev } from "./exeDev/testExeDev.ts";
import { requestSandboxReading } from "./requestSandboxReading.ts";
import { testSandboxReadings } from "./testSandboxReadings.ts";

const both = () => ({
  boat: testBoat("boat_seed", [{ name: "greenhouse", awakeSince: "2026-12-05T08:00:00Z" }]),
  exeDev: testExeDev("exe1.seed", [{ name: "trellis", status: "paused" }]),
});

test(
  "Boat's sandboxes keep arriving while exe.dev doesn't answer, and only exe.dev fails",
  testEffect(() =>
    Effect.gen(function* () {
      const providers = both();
      providers.exeDev.neverAnswer("ls");
      const { boat, exeDev, open } = yield* testSandboxReadings(providers);

      yield* open;
      yield* boat.until(({ reading }) => reading?.awake.length === 1);

      providers.boat.sandboxes.push({ name: "sprout", awakeSince: "2026-12-06T08:00:00Z" });
      yield* TestClock.adjust("10 seconds");
      yield* boat.until(({ reading }) => reading?.awake.length === 2);

      yield* TestClock.adjust("10 seconds");
      const { reading, failure } = yield* exeDev.until((current) => current.failure !== null);
      assert.equal(reading, null);
      assert.match(failure?.message ?? "", /exe\.dev/);
      assert.equal((yield* boat.current).failure, null);
    }),
  ),
);

test(
  "exe.dev's VMs arrive while Boat refuses its key",
  testEffect(() =>
    Effect.gen(function* () {
      const providers = both();
      providers.boat.refuseWith(403, "api_key_expired");
      const { boat, exeDev, open } = yield* testSandboxReadings(providers);

      yield* open;
      yield* exeDev.until(({ reading }) => reading?.notAwake.length === 1);
      const { failure } = yield* boat.until((current) => current.failure !== null);
      assert.match(failure?.message ?? "", /Boat/);
    }),
  ),
);

test(
  "clients and Fleet share a refresh and respect provider retry delays",
  testEffect(() =>
    Effect.gen(function* () {
      const service = testExeDev("exe1.seed", [{ name: "trellis", status: "paused" }]);
      const { exeDev, open } = yield* testSandboxReadings({ exeDev: service });
      const connection = yield* SubscriptionRef.get(exeDev.store.connection);
      assert(connection);
      const list = requestSandboxReading(exeDev, connection);
      const answers = yield* Effect.all([list, list, list], { concurrency: "unbounded" });

      for (const { reading } of answers) {
        assert.equal(reading?.notAwake[0]?.name, "trellis");
      }

      yield* TestClock.adjust("9 seconds");
      yield* list;
      assert.equal(service.requests.length, 1);
      yield* TestClock.adjust("1 second");
      service.refuseWith(429, "ls", 180);
      const limited = yield* list;
      assert.equal(limited.failure?.reason, "RateLimited");
      assert.equal(limited.reading?.notAwake[0]?.name, "trellis");
      service.answerAgain();
      yield* open;
      yield* TestClock.adjust("179 seconds");
      assert.equal((yield* list).failure?.reason, "RateLimited");
      assert.equal(service.requests.length, 2);
      yield* TestClock.adjust("1 second");
      assert.equal((yield* list).failure, null);
      assert.equal(service.requests.length, 3);
    }),
  ),
);

test(
  "a client waiting on a slow provider stops when the connection is removed",
  testEffect(() =>
    Effect.gen(function* () {
      const service = testExeDev("exe1.seed", []);
      service.neverAnswer("ls");
      const { exeDev } = yield* testSandboxReadings({ exeDev: service });
      const connection = yield* SubscriptionRef.get(exeDev.store.connection);
      assert(connection);
      const waiting = yield* Effect.forkScoped(requestSandboxReading(exeDev, connection));
      yield* TestClock.adjust("1 second");
      assert.equal(service.requests.length, 1);
      yield* SubscriptionRef.set(exeDev.store.connection, null);
      const answer = yield* Fiber.join(waiting);
      assert.equal(answer.reading, null);
      assert.match(answer.failure?.message ?? "", /connection changed/);
    }),
  ),
);
