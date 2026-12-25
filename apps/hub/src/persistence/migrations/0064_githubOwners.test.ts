import { Effect, Layer, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { GithubStore } from "../../github/githubStore.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const upgrade = upgradedTestDatabase(
  "0064_githubOwners",
  SqlClient.SqlClient.use(
    (sql) =>
      sql`insert into settings(id, github_json)
        values (1, '{"token":"github_pat_seed","login":"Gardener"}')`,
  ).pipe(Effect.asVoid),
);

test(
  "a token saved before each owner had its own is kept for the person who made it",
  liveEffect(() =>
    GithubStore.use(({ connection }) =>
      Effect.gen(function* () {
        assert.deepEqual<unknown>((yield* SubscriptionRef.get(connection))?.connections, [
          { owner: "gardener", token: "github_pat_seed", login: "Gardener" },
        ]);
      }),
    ).pipe(Effect.provide(GithubStore.layer.pipe(Layer.provide(upgrade)))),
  ),
);
