import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { makeControlQueries } from "./containerControl.ts";

test(
  "a lost reply leaves the outcome unknown, unlike a command that never reached the agent",
  testEffect(() =>
    Effect.gen(function* () {
      const machine = MachineId.make("aaaaaaaa-0000-4000-8000-000000000000");
      const queries = makeControlQueries();
      const offline = yield* queries.ask(machine, () => Effect.succeed(null));
      assert.equal(offline.unconfirmed, undefined);
      assert.match(offline.problem ?? "", /offline/);

      const pending = yield* queries
        .ask(machine, () => Effect.succeed("session"), 3)
        .pipe(Effect.forkScoped);

      yield* TestClock.adjust("95 seconds");
      const result = yield* Fiber.join(pending);
      assert.equal(result.unconfirmed, 3);
      assert.match(
        result.problem ?? "",
        /couldn't confirm.*Check the containers before trying again/,
      );
    }),
  ),
);
