import { Effect, Layer, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { GithubStore } from "../../github/githubStore.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const upgrade = upgradedTestDatabase(
  "0071_ignoredGithubOwners",
  SqlClient.SqlClient.use(
    (sql) =>
      sql`insert into settings(id, github_json)
        values (1, '[{"owner":"orchard","token":"github_pat_seed","login":"Gardener"}]')`,
  ).pipe(Effect.asVoid),
);

test(
  "tokens saved before owners could be ignored are kept, with nobody ignored",
  liveEffect(() =>
    GithubStore.use(({ connection }) =>
      Effect.gen(function* () {
        assert.deepEqual<unknown>(yield* SubscriptionRef.get(connection), {
          connections: [{ owner: "orchard", token: "github_pat_seed", login: "Gardener" }],
          ignored: [],
        });
      }),
    ).pipe(Effect.provide(GithubStore.layer.pipe(Layer.provide(upgrade)))),
  ),
);
