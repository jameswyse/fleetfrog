import { Effect, Layer, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { BackupStore } from "../../backups/backupStore.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const upgrade = upgradedTestDatabase(
  "0052_bucketBackups",
  SqlClient.SqlClient.use((sql) => sql`insert into settings(id) values (1)`).pipe(Effect.asVoid),
);

test(
  "an upgraded installation has no backups until somebody sets them up",
  liveEffect(() =>
    BackupStore.use(({ settings, runs }) =>
      Effect.gen(function* () {
        assert.equal(yield* SubscriptionRef.get(settings), null);
        assert.deepEqual(yield* runs, []);
      }),
    ).pipe(Effect.provide(BackupStore.layer.pipe(Layer.provide(upgrade)))),
  ),
);
