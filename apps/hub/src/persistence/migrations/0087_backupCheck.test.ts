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
  "0087_backupCheck",
  SqlClient.SqlClient.use((sql) =>
    Effect.gen(function* () {
      yield* sql`insert into settings(id,backup_json) values (1,${JSON.stringify(saved)})`;
      yield* sql`insert into backup_runs(key,started_at,ended_at,bytes,failure) values
          ('good.tar',now(),now(),1,null),('failed.tar',now(),now(),null,'The size was wrong.')`;
    }),
  ),
);

test(
  "an upgraded hub keeps its bucket, hasn't checked a backup, and distrusts one that failed",
  liveEffect(() =>
    BackupStore.use(({ settings, lastCheck, unproven }) =>
      Effect.gen(function* () {
        assert.deepEqual<unknown>(yield* SubscriptionRef.get(settings), saved);
        assert.equal(yield* lastCheck, null);
        assert.deepEqual([...(yield* unproven)], ["failed.tar"]);
      }),
    ).pipe(Effect.provide(BackupStore.layer.pipe(Layer.provide(upgrade)))),
  ),
);
