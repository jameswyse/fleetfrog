import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { TestDatabase } from "../../persistence/testDatabase.ts";
import { chosenCalls } from "./chosenCalls.ts";

test(
  "finding the first readable copy reads tool calls once without an anti join",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const calls = yield* chosenCalls(
        { owner: UserId.make(randomUUID()), projects: "all" },
        { from: "2026-06-01", to: "2026-06-30", timeZone: "UTC" },
        sql`true`,
      );

      const plan =
        yield* sql`explain (costs off) select c.tool from ${calls.from} where ${calls.areChosen}`;

      const steps = plan.map((row) => String(row["QUERY PLAN"]));

      assert.equal(steps.filter((step) => /\bon history_tool_calls\b/.test(step)).length, 1);
      assert.deepEqual(
        steps.filter((step) => step.includes("Anti Join")),
        [],
      );
    }).pipe(Effect.provide(TestDatabase)),
  ),
);
