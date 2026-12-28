import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = randomUUID();
const other = randomUUID();
const session = randomUUID();

const upgrade = upgradedTestDatabase(
  "0131_storedInsights",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    for (const id of [owner, other]) {
      yield* sql`insert into users(id,email,display_name,role,created_at)
        values (${id},${id + "@example.test"},'Reader','admin','2026-01-01')`;
    }

    yield* sql`insert into history_sessions(owner,session,events,target) values (${owner},${session},1,1)`;
  }),
);

test(
  "appending keeps reports but moving, replacing or deleting a session drops only its owner's reports",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const save = (
        id: string,
      ) => sql`insert into insight_reports(owner,zone,preset,part,day,version,report)
        values (${id},'UTC','month','tools',current_date,'1','{}')`;

      yield* save(other);
      yield* save(owner);
      yield* sql`update history_sessions set events=2,target=2`;
      assert.equal((yield* sql`select 1 from insight_reports where report is not null`).length, 2);

      for (const change of [
        sql`update history_sessions set assigned_project='orchard'`,
        sql`update history_sessions set project='grove'`,
        sql`update history_sessions set replaced=replaced+1`,
        sql`update history_sessions set purged=true,project=null,events=0,target=0`,
        sql`delete from history_sessions`,
      ]) {
        yield* change;
        assert.deepEqual(yield* sql`select owner from insight_reports where report is not null`, [
          { owner: other },
        ]);
        assert.deepEqual(yield* sql`select report from insight_reports where owner=${owner}`, [
          { report: null },
        ]);
        yield* sql`update insight_reports set report='{}',version='1' where owner=${owner}`;
      }

      yield* sql`delete from users where id=${owner}`;
      assert.deepEqual(yield* sql`select owner from insight_reports`, [{ owner: other }]);
    }).pipe(Effect.provide(upgrade)),
  ),
);
