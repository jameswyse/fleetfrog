import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { defaultPreferences } from "@fleetfrog/protocol/domain/preferences";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { PreferencesStore } from "../../settings/preferencesStore.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const upgrade = upgradedTestDatabase(
  "0121_usageBreakdowns",
  SqlClient.SqlClient.use((sql) => {
    const saved = JSON.stringify({ ...defaultPreferences, usage: { by: "model" } });

    return sql`insert into settings (id,open_preferences_json) values (1,${saved})`.pipe(
      Effect.asVoid,
    );
  }),
);

test(
  "the hub keeps an earlier Usage grouping and can save type and speed",
  testEffect(() =>
    Effect.gen(function* () {
      const { get, update } = yield* PreferencesStore;
      assert.equal((yield* get(null)).usage.by, "model");

      for (const by of ["type", "speed"] as const) {
        yield* update(null, { usage: { by } });
        assert.equal((yield* get(null)).usage.by, by);
      }
    }).pipe(Effect.provide(PreferencesStore.layer.pipe(Layer.provide(upgrade)))),
  ),
);
