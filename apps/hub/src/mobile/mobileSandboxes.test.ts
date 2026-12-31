import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { testBoat } from "../sandboxes/boat/testBoat.ts";
import { testExeDev } from "../sandboxes/exeDev/testExeDev.ts";
import { SandboxConnections } from "../sandboxes/sandboxConnections.ts";
import { testSandboxReadings } from "../sandboxes/testSandboxReadings.ts";
import { mobileSandboxes } from "./mobileSandboxes.ts";

test(
  "mobile counts awake and paused sandboxes and withholds the count on provider failure",
  testEffect(() =>
    Effect.gen(function* () {
      const boat = testBoat("boat_seed", [
        { name: "greenhouse", awakeSince: "2026-12-05T08:00:00Z" },
      ]);

      const exeDev = testExeDev("exe1.seed", [
        { name: "trellis", status: "paused" },
        { name: "seedling", samples: [{ timestamp: "1970-01-01T00:00:00Z", cores: 2.1 }] },
      ]);

      const connections = yield* testSandboxReadings({ boat, exeDev });

      const read = mobileSandboxes({
        owner: UserId.make("1569baba-cfa0-40b2-b1eb-2089f1bae508"),
        role: "admin",
      }).pipe(Effect.provideService(SandboxConnections, connections));

      const current = yield* read;
      assert.equal(current?.count, 3);
      assert.match(current?.providers[0]?.sandboxes[0], { name: "greenhouse", awake: true });
      assert.match(current?.providers[1]?.sandboxes[0], { name: "seedling", awake: true, cpu: 1 });
      assert.match(current?.providers[1]?.sandboxes[1], { name: "trellis", awake: false });
      boat.refuseWith(403, "api_key_expired");
      yield* TestClock.adjust("30 seconds");

      const stale = yield* read;
      assert.equal(stale?.count, null);
      assert(stale?.providers[0]?.failure);
      assert.equal(stale.providers[0].sandboxes[0]?.name, "greenhouse");
    }),
  ),
);
