import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { SessionId } from "@fleetfrog/protocol/domain/history";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { readSession } from "../../history/readHistory.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const project = randomUUID();
const session = SessionId.make(randomUUID());
const source = randomUUID();

const upgrade = upgradedTestDatabase(
  "0005_session_projects",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;
    yield* sql`insert into history_sessions(owner,session,project,source,machine,events,target)
      values (${owner},${session},${project},${source},'workshop',1,2)`;
    yield* sql`insert into history_events(owner,session,ordinal,kind,body,details)
      values (${owner},${session},0,'session','/work/pond',
        '{"kind":"session","at":null,"turn":null,"model":null}')`;
  }),
);

test(
  "an older session keeps its matched project and a replayed purge clears an uncached move",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const read = readSession({ owner, projects: "all" }, { _tag: "Session", session });
      const original = yield* read;
      assert.match(original, {
        session: { project, matchedProject: project, machine: "workshop", incomplete: true },
        events: [{ ordinal: 0, event: { body: "/work/pond" } }],
      });

      const destination = randomUUID();
      yield* sql`update history_sessions set assigned_project=${destination} where session=${session}`;
      assert.match(yield* read, { session: { project: destination, matchedProject: project } });

      yield* sql`select purge_codex_session(${owner},${session})`;
      yield* sql`select purge_codex_session(${owner},${session})`;
      assert.equal((yield* Effect.flip(read))._tag, "Denied");
      assert.deepEqual(yield* sql`select project,assigned_project from history_sessions`, [
        { project: null, assigned_project: null },
      ]);
    }).pipe(Effect.provide(upgrade)),
  ),
);
