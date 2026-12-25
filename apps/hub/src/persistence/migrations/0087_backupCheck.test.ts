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
  SqlClient.SqlClient.use(
    (sql) => sql`insert into settings(id,backup_json) values (1,${JSON.stringify(saved)})`,
  ).pipe(Effect.asVoid),
);

test(
  "an upgraded hub keeps its bucket and hasn't checked a backup yet",
  liveEffect(() =>
    BackupStore.use(({ settings, lastCheck }) =>
      Effect.gen(function* () {
        assert.deepEqual<unknown>(yield* SubscriptionRef.get(settings), saved);
        assert.equal(yield* lastCheck, null);
      }),
    ).pipe(Effect.provide(BackupStore.layer.pipe(Layer.provide(upgrade)))),
  ),
);
