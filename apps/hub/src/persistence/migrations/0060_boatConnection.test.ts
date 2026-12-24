import { Effect, Layer, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { BoatStore } from "../../boat/boatStore.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const upgrade = upgradedTestDatabase(
  "0060_boatConnection",
  SqlClient.SqlClient.use((sql) => sql`insert into settings(id) values (1)`).pipe(Effect.asVoid),
);

test(
  "an upgraded installation isn't connected to Boat until somebody connects it",
  liveEffect(() =>
    BoatStore.use(({ connection }) =>
      Effect.gen(function* () {
        assert.equal(yield* SubscriptionRef.get(connection), null);
      }),
    ).pipe(Effect.provide(BoatStore.layer.pipe(Layer.provide(upgrade)))),
  ),
);
