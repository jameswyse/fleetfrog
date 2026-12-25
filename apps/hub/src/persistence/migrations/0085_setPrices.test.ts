import { Effect, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { CleanupStore } from "../../settings/cleanupStore.ts";
import { PriceStore } from "../../settings/priceStore.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const cleanup = { ignoredBranches: ["release"] };
const price = { input: 1.5, output: 6, cacheRead: 0.15, cacheWrite: null };

const upgrade = upgradedTestDatabase(
  "0085_setPrices",
  SqlClient.SqlClient.use(
    (sql) => sql`insert into settings (id, cleanup_json) values (1, ${JSON.stringify(cleanup)})`,
  ).pipe(Effect.asVoid),
);

const saved = PriceStore.use(({ settings }) => SubscriptionRef.get(settings)).pipe(
  Effect.provide(PriceStore.layer),
);

test(
  "an upgraded hub has no set prices, keeps its other settings, and remembers a price",
  liveEffect(() =>
    Effect.gen(function* () {
      assert.deepEqual(yield* saved, []);

      yield* PriceStore.use(({ update }) => update({ model: "orchard-large", price })).pipe(
        Effect.provide(PriceStore.layer),
      );

      assert.deepEqual(yield* saved, [{ model: "orchard-large", ...price }]);
      assert.deepEqual(
        yield* CleanupStore.use(({ settings }) => SubscriptionRef.get(settings)).pipe(
          Effect.provide(CleanupStore.layer),
        ),
        cleanup,
      );
    }).pipe(Effect.provide(upgrade)),
  ),
);
