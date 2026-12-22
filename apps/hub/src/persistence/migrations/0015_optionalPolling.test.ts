import { Effect, Layer, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { defaultPollingSettings } from "@fleetfrog/protocol/domain/polling";
import { defaultPreferences } from "@fleetfrog/protocol/domain/preferences";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { PollingStore } from "../../settings/pollingStore.ts";
import { PreferencesStore } from "../../settings/preferencesStore.ts";
import { overlapWrites } from "../testDatabase.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const polling = PollingStore.use(({ settings }) => SubscriptionRef.get(settings));

test(
  "an upgrade keeps saved polling intervals",
  testEffect(() =>
    Effect.gen(function* () {
      const saved = { ...defaultPollingSettings, discoverySeconds: 600 };

      const database = upgradedTestDatabase(
        "0015_optionalPolling",
        SqlClient.SqlClient.use((sql) =>
          sql`insert into settings (id, polling_json) values (1, ${JSON.stringify(saved)})`.pipe(
            Effect.asVoid,
          ),
        ),
      );

      assert.deepEqual(
        yield* polling.pipe(Effect.provide(PollingStore.layer.pipe(Layer.provide(database)))),
        saved,
      );
    }),
  ),
);

test(
  "a hub upgraded before its first save can store other settings and read the polling defaults",
  testEffect(() =>
    Effect.gen(function* () {
      yield* PreferencesStore.use((preferences) =>
        preferences.update(null, { colorScheme: "dark" }),
      ).pipe(Effect.provide(PreferencesStore.layer));
      assert.deepEqual(
        yield* polling.pipe(Effect.provide(PollingStore.layer)),
        defaultPollingSettings,
      );
    }).pipe(Effect.provide(upgradedTestDatabase("0015_optionalPolling", Effect.void))),
  ),
);

test(
  "overlapping first saves keep both dashboard preferences and polling intervals",
  testEffect(() =>
    Effect.gen(function* () {
      const preferences = yield* PreferencesStore;
      const intervals = yield* PollingStore;
      const saved = { ...defaultPreferences, colorScheme: "dark" } as const;
      const patch = { discoverySeconds: 600 };

      yield* overlapWrites(
        preferences.update(null, { colorScheme: "dark" }),
        intervals.update(patch),
      );

      assert.deepEqual(yield* preferences.get(null), saved);
      assert.deepEqual(yield* polling.pipe(Effect.provide(Layer.fresh(PollingStore.layer))), {
        ...defaultPollingSettings,
        ...patch,
      });
    }).pipe(
      Effect.provide(
        Layer.merge(PreferencesStore.layer, PollingStore.layer).pipe(
          Layer.provideMerge(upgradedTestDatabase("0015_optionalPolling", Effect.void)),
        ),
      ),
    ),
  ),
);
