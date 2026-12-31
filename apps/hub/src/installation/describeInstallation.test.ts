import { DateTime, Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { upgradedTestDatabase } from "../persistence/migrations/testDatabaseUpgrade.ts";
import { TestDatabase } from "../persistence/testDatabase.ts";
import { describeInstallation } from "./describeInstallation.ts";

test(
  "a restore says what each client can reach again",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`insert into users(id,email,display_name,role,created_at)
        values('gardener','gardener@example.com','Gardener','admin','2026-01-01T00:00:00.000Z')`;
      yield* sql`insert into project_grants(id,owner,token_hash,label,access,project_ids,history_read)
        values('a','gardener','a','Editor','edit',null,true),
          ('b','gardener','b','Planner','read',null,false),
          ('c','gardener','c','Visitor','read','{orchard}',true),
          ('d','gardener','d','Watcher','read','{orchard,pond}',false)`;

      const described = yield* describeInstallation({
        takenAt: yield* DateTime.now,
        migration: 1,
      });

      const [, clients = ""] = described.split("Settings › Clients)\n");

      assert.deepEqual(clients.split("\n\n", 1).join("").split("\n"), [
        "  Editor   gardener@example.com, can edit all projects, can read sessions",
        "  Planner  gardener@example.com, can read all projects",
        "  Visitor  gardener@example.com, can read 1 project, can read sessions",
        "  Watcher  gardener@example.com, can read 2 projects",
      ]);
    }).pipe(Effect.provide(TestDatabase)),
  ),
);

test(
  "a restore of a backup from before the Library had folders counts its items",
  liveEffect(() =>
    Effect.void.pipe(
      Effect.provide(
        upgradedTestDatabase(
          "0173_libraryTree",
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* sql`insert into users(id,email,display_name,role,created_at)
              values('gardener','gardener@example.com','Gardener','admin','2026-01-01T00:00:00.000Z')`;
            yield* sql`insert into library_items(owner,title,trashed_at)
              values('gardener','Kept',null),('gardener','Trashed',now())`;

            const described = yield* describeInstallation({
              takenAt: yield* DateTime.now,
              migration: 172,
            });

            assert.match(described, /0 sessions and 1 Library item\./u);
          }),
        ),
      ),
    ),
  ),
);
