import { randomUUID } from "node:crypto";

import { DateTime, Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { readResets, recordResets } from "../../limits/limitResets.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());

const upgrade = upgradedTestDatabase(
  "9000_limitResets",
  SqlClient.SqlClient.use(
    (sql) => sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin',now())`,
  ),
);

test(
  "an upgraded hub starts without resets, keeps new ones and deletes them with their account",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const start = DateTime.makeUnsafe("2026-06-01T00:00:00Z");

      const report = (usedPercent: number, minutes: number) =>
        recordResets({
          owner,
          tool: "codex",
          account: "shared",
          askedAt: null,
          reading: {
            plan: "pro",
            readAt: DateTime.add(start, { minutes }),
            windows: [
              {
                minutes: 10_080,
                name: null,
                usedPercent,
                resetsAt: DateTime.add(start, { days: 3 }),
              },
            ],
          },
        });

      assert.deepEqual(yield* readResets(owner), []);
      yield* report(70, 0);
      yield* report(0, 10);
      assert.match(yield* readResets(owner), [{ usedPercent: 70, kind: "early" }]);

      yield* sql`delete from users where id=${owner}`;
      assert.deepEqual(yield* readResets(owner), []);
      assert.deepEqual(yield* sql`select * from limit_readings`, []);
    }).pipe(Effect.provide(upgrade)),
  ),
);
