import { Effect, Layer, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { GithubStore } from "../../github/githubStore.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const upgrade = upgradedTestDatabase(
  "0057_githubConnection",
  SqlClient.SqlClient.use((sql) => sql`insert into settings(id) values (1)`).pipe(Effect.asVoid),
);

test(
  "an upgraded installation isn't connected to GitHub until somebody connects it",
  liveEffect(() =>
    GithubStore.use(({ connection }) =>
      Effect.gen(function* () {
        assert.equal(yield* SubscriptionRef.get(connection), null);
      }),
    ).pipe(Effect.provide(GithubStore.layer.pipe(Layer.provide(upgrade)))),
  ),
);
