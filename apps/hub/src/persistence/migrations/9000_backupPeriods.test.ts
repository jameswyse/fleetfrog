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
  hour: 4,
  timeZone: "Australia/Brisbane",
  keep: 30,
  addressing: "path",
};

const upgrade = upgradedTestDatabase(
  "9000_backupPeriods",
  SqlClient.SqlClient.use(
    (sql) => sql`insert into settings(id,backup_json) values (1,${JSON.stringify(saved)})`,
  ).pipe(Effect.asVoid),
);

test(
  "an upgraded hub still backs up every day and keeps only its newest files",
  liveEffect(() =>
    BackupStore.use(({ settings }) =>
      Effect.gen(function* () {
        assert.deepEqual<unknown>(yield* SubscriptionRef.get(settings), {
          ...saved,
          every: "day",
          keepDaily: 0,
          keepWeekly: 0,
          keepMonthly: 0,
          keepYearly: 0,
        });
      }),
    ).pipe(Effect.provide(BackupStore.layer.pipe(Layer.provide(upgrade)))),
  ),
);
