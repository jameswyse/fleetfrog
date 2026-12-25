import { Effect, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { SandboxConnections } from "../../sandboxes/sandboxConnections.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const upgrade = upgradedTestDatabase(
  "0074_exeDevConnection",
  SqlClient.SqlClient.use(
    (sql) =>
      sql`insert into settings (id, boat_json) values (1, ${JSON.stringify({ key: "boat_seed" })})`,
  ).pipe(Effect.asVoid),
);

const savedKeys = SandboxConnections.use(({ boat, exeDev }) =>
  Effect.all([
    SubscriptionRef.get(boat.store.connection),
    SubscriptionRef.get(exeDev.store.connection),
  ]),
).pipe(Effect.provide(SandboxConnections.layer));

test(
  "Boat stays connected through an upgrade, and exe.dev's token is kept beside its key",
  liveEffect(() =>
    Effect.gen(function* () {
      assert.deepEqual(yield* savedKeys, [{ key: "boat_seed" }, null]);

      yield* SandboxConnections.use(({ exeDev }) =>
        exeDev.store.save(
          () => ({ key: "exe1.seed" }),
          () => Effect.void,
        ),
      ).pipe(Effect.provide(SandboxConnections.layer));

      assert.deepEqual(yield* savedKeys, [{ key: "boat_seed" }, { key: "exe1.seed" }]);
    }).pipe(Effect.provide(upgrade)),
  ),
);
