import { NodeServices } from "@effect/platform-node";
import { Effect, FileSystem, Layer, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { BackupEncryption } from "../../backups/backupEncryption.ts";
import { testHubConfig } from "../../testHubConfig.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const upgrade = upgradedTestDatabase(
  "9001_backupRecipient",
  SqlClient.SqlClient.use((sql) => sql`insert into settings (id) values (1)`).pipe(Effect.asVoid),
);

test(
  "an upgraded hub leaves backups unencrypted until an admin turns encryption on",
  liveEffect(() =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const config = testHubConfig({ dataDirectory: yield* fs.makeTempDirectoryScoped() });

      yield* BackupEncryption.use(({ recipient, key, change }) =>
        Effect.gen(function* () {
          assert.equal(yield* SubscriptionRef.get(recipient), null);

          yield* change((yield* key).recipient, Effect.void);

          assert.match(String(yield* SubscriptionRef.get(recipient)), /^age1/);
        }),
      ).pipe(Effect.provide(BackupEncryption.layer.pipe(Layer.provide([upgrade, config]))));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  ),
);
