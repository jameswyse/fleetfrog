import { Effect, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { SandboxConnections } from "../../sandboxes/sandboxConnections.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const upgrade = upgradedTestDatabase(
  "0076_flyConnection",
  SqlClient.SqlClient.use(
    (sql) =>
      sql`insert into settings (id, boat_json, exe_dev_json)
        values (1, ${JSON.stringify({ key: "boat_seed" })}, ${JSON.stringify({ key: "exe1.seed" })})`,
  ).pipe(Effect.asVoid),
);

const savedKeys = SandboxConnections.use(({ boat, exeDev, fly }) =>
  Effect.all([
    SubscriptionRef.get(boat.store.connection),
    SubscriptionRef.get(exeDev.store.connection),
    SubscriptionRef.get(fly.store.connection),
  ]),
).pipe(Effect.provide(SandboxConnections.layer));

test(
  "Boat and exe.dev stay connected through an upgrade, and Fly.io's token is kept beside theirs",
  liveEffect(() =>
    Effect.gen(function* () {
      assert.deepEqual(yield* savedKeys, [{ key: "boat_seed" }, { key: "exe1.seed" }, null]);

      yield* SandboxConnections.use(({ fly }) =>
        fly.store.save(
          () => ({ key: "fm2_seed" }),
          () => Effect.void,
        ),
      ).pipe(Effect.provide(SandboxConnections.layer));

      assert.deepEqual(yield* savedKeys, [
        { key: "boat_seed" },
        { key: "exe1.seed" },
        { key: "fm2_seed" },
      ]);
    }).pipe(Effect.provide(upgrade)),
  ),
);
