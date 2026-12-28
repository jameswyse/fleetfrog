import { randomUUID } from "node:crypto";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { ConfigProvider, Effect, FileSystem } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { overlapWrites, TestDatabase } from "../persistence/testDatabase.ts";
import { testHubConfig } from "../testHubConfig.ts";
import { refuseNewerDatabase } from "./upgrade.ts";
import { finishClone } from "./upgradeClone.ts";

test(
  "a restart waits for undo to publish the dump and leaves it intact",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped();
      const marker = path.join(directory, "clone");
      const dump = path.join(directory, "database.dump");
      const partial = dump + ".partial-" + randomUUID();
      yield* fs.writeFileString(marker, randomUUID());
      yield* fs.writeFileString(partial, "saved before upgrading");

      yield* overlapWrites(
        sql`select pg_advisory_xact_lock(hashtextextended('finish upgrade copy', 0))`,
        finishClone(directory).pipe(
          Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({}))),
        ),
        Effect.gen(function* () {
          yield* fs.rename(partial, dump);
          yield* fs.remove(marker);
        }).pipe(Effect.orDie),
      );

      assert.equal(yield* fs.readFileString(dump), "saved before upgrading");
    }).pipe(Effect.scoped, Effect.provide([TestDatabase, NodeServices.layer])),
  ),
);

const refusalWithDetails = Effect.fnUntraced(function* (
  details: string | null,
  dump: string = "database.dump",
) {
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const dataDirectory = yield* fs.makeTempDirectoryScoped();

  if (details !== null) {
    const copy = path.join(dataDirectory, "before-upgrade");
    yield* fs.makeDirectory(copy);
    yield* fs.writeFileString(path.join(copy, "backup.json"), details);
    yield* fs.writeFileString(path.join(copy, dump), "dump");
  }

  yield* sql`insert into effect_sql_migrations(migration_id,name) values(9999,'fromTheFuture')
    on conflict do nothing`;

  const refusal = yield* refuseNewerDatabase.pipe(
    Effect.provide(testHubConfig({ dataDirectory })),
    Effect.flip,
  );

  assert(refusal._tag === "InvalidHubSetup");

  return refusal.message;
});

test(
  "a hub that finds a newer database offers the copy from before the upgrade when it can read it",
  liveEffect(() =>
    Effect.gen(function* () {
      yield* refuseNewerDatabase.pipe(Effect.provide(testHubConfig()));

      const copyFrom = (migration: number) =>
        `{"takenAt":"2026-12-20T03:04:05.000Z","migration":${migration}}`;

      const offered = yield* refusalWithDetails(copyFrom(1));
      assert.match(offered, /2026-12-20 03:04 UTC[^]*fleetfrog-hub undo-upgrade/);

      assert.match(
        yield* refusalWithDetails(copyFrom(1), "database.dump.partial"),
        /restore a backup/,
      );

      for (const unusable of [null, copyFrom(9998), copyFrom(1).slice(0, 20)]) {
        assert.match(yield* refusalWithDetails(unusable), /restore a backup/);
      }
    }).pipe(Effect.scoped, Effect.provide([TestDatabase, NodeServices.layer])),
  ),
);
