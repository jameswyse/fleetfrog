import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { readCallCounts } from "../../history/activity/readCallCounts.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const identity = randomUUID();
const original = randomUUID();
const copy = randomUUID();

const upgrade = upgradedTestDatabase(
  "0120_earlierCalls",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;
    yield* sql`insert into history_sessions(owner,session,calls_prepared_from)
      values (${owner},${original},'/0/'),(${owner},${copy},'/0/')`;
    yield* sql`insert into history_tool_calls(owner,session,ordinal,identity,at,tool,repeated)
      values (${owner},${original},1,${identity},'2026-06-01T23:59:00Z','shell',false),
        (${owner},${copy},1,${identity},'2026-06-02T00:01:00Z','shell',false),
        (${owner},${copy},2,null,'2026-06-02T00:02:00Z','read',false)`;
  }),
);

test(
  "reports still distinguish copied and unidentified calls prepared before the upgrade",
  liveEffect(() =>
    Effect.gen(function* () {
      const report = yield* readCallCounts(
        { owner, projects: "all" },
        {
          from: "2026-06-02",
          to: "2026-06-02",
          timeZone: "UTC",
          count: "calls",
          by: "tool",
          order: "calls",
          limit: 10,
        },
      );

      assert.match(report, { total: { calls: 1 }, groups: [{ id: "read", calls: 1 }] });
    }).pipe(Effect.provide(upgrade)),
  ),
);
