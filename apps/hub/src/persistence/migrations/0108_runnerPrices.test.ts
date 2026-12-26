import { Effect, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { PriceStore } from "../../settings/priceStore.ts";
import { RunnerPriceStore } from "../../settings/runnerPriceStore.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const models = [
  { model: "orchard-large", input: 1.5, output: 6, cacheRead: null, cacheWrite: null },
];

const upgrade = upgradedTestDatabase(
  "0108_runnerPrices",
  SqlClient.SqlClient.use(
    (sql) => sql`insert into settings (id, prices_json) values (1, ${JSON.stringify(models)})`,
  ).pipe(Effect.asVoid),
);

const saved = RunnerPriceStore.use(({ settings }) => SubscriptionRef.get(settings)).pipe(
  Effect.provide(RunnerPriceStore.layer),
);

test(
  "an upgrade preserves model prices and starts with no runner price overrides",
  liveEffect(() =>
    Effect.gen(function* () {
      assert.deepEqual(yield* saved, []);
      const change = { runner: { _tag: "BuiltIn", name: "Linux x64" }, price: 0.02 } as const;
      yield* RunnerPriceStore.use(({ update }) => update(change)).pipe(
        Effect.provide(RunnerPriceStore.layer),
      );
      assert.deepEqual(yield* saved, [change]);
      assert.deepEqual(
        yield* PriceStore.use(({ settings }) => SubscriptionRef.get(settings)).pipe(
          Effect.provide(PriceStore.layer),
        ),
        models,
      );
    }).pipe(Effect.provide(upgrade)),
  ),
);
