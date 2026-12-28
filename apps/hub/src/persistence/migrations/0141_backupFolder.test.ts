import { Effect, Layer, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { BackupStore } from "../../backups/backupStore.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const saved = {
  endpoint: "https://s3.example.test",
  region: "us-east-1",
  bucket: "orchard",
  folder: "garden",
  accessKeyId: "gardener",
  secretAccessKey: "gardener-secret",
  every: "day",
  hour: 4,
  timeZone: "Australia/Brisbane",
  keep: 3,
  keepDaily: 7,
  keepWeekly: 4,
  keepMonthly: 6,
  keepYearly: 0,
  addressing: "path",
};

const upgrade = upgradedTestDatabase(
  "0141_backupFolder",
  SqlClient.SqlClient.use((sql) =>
    Effect.gen(function* () {
      yield* sql`insert into settings(id,backup_json) values (1,${JSON.stringify(saved)})`;
      yield* sql`insert into backup_runs(key,started_at,ended_at,bytes,failure) values
          ('good.tar',now(),now(),1,null),('failed.tar',now(),now(),null,'The size was wrong.')`;
    }),
  ),
);

test(
  "adding folder backups leaves bucket settings and runs intact",
  liveEffect(() =>
    BackupStore.use(({ settings, runs, folder, savedPolicy }) =>
      Effect.gen(function* () {
        assert.deepEqual<unknown>(yield* SubscriptionRef.get(settings), saved);
        assert.equal(yield* SubscriptionRef.get(folder), null);
        assert.equal(yield* SubscriptionRef.get(savedPolicy), null);
        assert.deepEqual((yield* runs).map((run) => run.key).toSorted(), [
          "failed.tar",
          "good.tar",
        ]);
      }),
    ).pipe(Effect.provide(BackupStore.layer.pipe(Layer.provide(upgrade)))),
  ),
);
