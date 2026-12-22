import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { readUsage } from "../../usage/readUsage.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const machine = MachineId.make(randomUUID());
const session = randomUUID();

const upgrade = upgradedTestDatabase(
  "0030_claudeCollection",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;
    yield* sql`insert into machines(id,owner,token_hash,info_json,discovery_roots_json,paired_at)
      values (${machine},${owner},'paired','{}','[]','2026-02-01T00:00:00.000Z')`;
    yield* sql`insert into history_sessions(owner,session,machine,claude_session)
      values (${owner},${session},${machine},${session})`;
    yield* sql`insert into history_usage(owner,session,start,model,input,cache_read,cache_write,output)
      values (${owner},${session},'2026-06-20T10:00:00Z','heron',10,0,0,5),
        (${owner},${session},'2026-07-01T10:00:00Z','swift',2,0,0,1)`;
  }),
);

test(
  "an upgrade warns about history that could have expired after pairing but before collection",
  liveEffect(() =>
    Effect.gen(function* () {
      const legacy = yield* readUsage(
        { owner, projects: "all" },
        { from: "2026-04-01", to: "2026-06-30", timeZone: "UTC", by: "machine" },
      );

      assert.equal(legacy.total.output, 5);
      assert.notEqual(legacy.claudeUsageMayBeIncompleteBefore, null);
    }).pipe(Effect.provide(upgrade)),
  ),
);

test(
  "the cutoff follows the report's time zone and excludes later usage",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`update claude_collection set observed_at='2026-06-30T18:00:00Z'`;

      const report = (from: string, timeZone: string) =>
        readUsage({ owner, projects: "all" }, { from, to: "2026-07-01", timeZone, by: "machine" });

      assert.match(yield* report("2026-03-01", "UTC"), {
        claudeUsageMayBeIncompleteBefore: "2026-05-31",
        total: { output: 6 },
      });
      assert.match(yield* report("2026-05-31", "Australia/Brisbane"), {
        claudeUsageMayBeIncompleteBefore: "2026-06-01",
      });
      assert.match(yield* report("2026-06-01", "Australia/Brisbane"), {
        claudeUsageMayBeIncompleteBefore: null,
      });

      const range = { from: "2026-03-01", to: "2026-07-01", timeZone: "UTC", by: "model" } as const;

      assert.match(yield* readUsage({ owner, projects: "all" }, { ...range, model: "swift" }), {
        claudeUsageMayBeIncompleteBefore: null,
        total: { output: 1 },
      });
      assert.match(yield* readUsage({ owner, projects: [randomUUID()] }, range), {
        claudeUsageMayBeIncompleteBefore: null,
        total: { sessions: 0 },
      });
    }).pipe(Effect.provide(upgrade)),
  ),
);
