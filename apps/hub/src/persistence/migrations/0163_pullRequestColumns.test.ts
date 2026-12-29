import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { defaultPreferences } from "@fleetfrog/protocol/domain/preferences";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { PreferencesStore } from "../../settings/preferencesStore.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

for (const pullRequests of [
  {
    compact: true,
    groupByRepo: true,
    columnOrder: ["author", "status", "checks", "branch", "changes", "local", "opened", "updated"],
    hiddenColumns: ["branch", "local"],
  },
  {
    compact: false,
    groupByRepo: false,
    hiddenColumns: ["checks", "updated"],
    columnOrder: ["local", "author", "status", "checks", "branch", "changes", "opened", "updated"],
  },
]) {
  const upgrade = upgradedTestDatabase(
    "0163_pullRequestColumns",
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const saved = JSON.stringify({ ...defaultPreferences, pullRequests });
      yield* sql`insert into settings(id,open_preferences_json) values (1,${saved})`;
    }),
  );

  test(
    `the saved ${pullRequests.compact ? "compact" : "regular"} pull request view keeps its choices and can turn comments on after an upgrade`,
    testEffect(() =>
      Effect.gen(function* () {
        const { get, update } = yield* PreferencesStore;
        assert.deepEqual<unknown>((yield* get(null)).pullRequests, {
          ...pullRequests,
          hiddenColumns: [...pullRequests.hiddenColumns, "comments"],
          sort: { by: "updated", descending: true },
        });
        yield* update(null, { pullRequests: { hiddenColumns: ["reviewers"] } });
        assert.deepEqual((yield* get(null)).pullRequests.hiddenColumns, ["reviewers"]);
      }).pipe(Effect.provide(PreferencesStore.layer.pipe(Layer.provideMerge(upgrade)))),
    ),
  );
}
