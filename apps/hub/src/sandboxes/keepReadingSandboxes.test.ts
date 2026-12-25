import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { testBoat } from "./boat/testBoat.ts";
import { testExeDev } from "./exeDev/testExeDev.ts";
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
