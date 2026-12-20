import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { any, assert, test } from "ubqtest";

import { NativeSessionId, SessionId } from "@fleetfrog/protocol/domain/history";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { manageHistory } from "../../history/manage.ts";
import { readHistory } from "../../history/read.ts";
import { upgradedTestDatabase } from "./upgradedTestDatabase.ts";

const owner = UserId.make(randomUUID());
const machine = randomUUID();
const source = randomUUID();
const local = randomUUID();
const missing = randomUUID();
const project = randomUUID();
const assigned = randomUUID();
const session = SessionId.make(randomUUID());
const deleted = SessionId.make(randomUUID());

const upgrade = upgradedTestDatabase(
  "0006_history_tools",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;
    yield* sql`insert into machines(id,token_hash,info_json,discovery_roots_json,paired_at)
      values (${machine},'paired','{}','[]','2026-01-01T00:00:00.000Z')`;
    yield* sql`insert into checkouts(machine_id,path,checkout_json)
      values (${machine},'/pond','{"identity":{"_tag":"Remote","host":"example.test","path":"pond"}}'),
             (${machine},'/local','{"identity":{"_tag":"RootCommit","sha":"abcd1234"}}')`;
    yield* sql`insert into history_sources(id,owner,machine,project,folder,conflicts)
      values (${source},${owner},${machine},${project},'/pond','{}'),
             (${local},${owner},${machine},${project},'/local','{}'),
             (${missing},${owner},${machine},${project},'/gone','{}')`;
    yield* sql`insert into history_sessions(owner,session,project,assigned_project,source,machine,events,target)
      values (${owner},${session},${project},${assigned},${source},${machine},1,2)`;
    yield* sql`insert into history_events(owner,session,ordinal,kind,body,details)
      values (${owner},${session},0,'session','/pond',
        '{"kind":"session","at":null,"turn":null,"model":null}')`;
    yield* sql`select purge_codex_session(${owner},${deleted})`;
  }),
);

test(
  "an upgrade keeps Codex approvals, reassigned sessions and deletion receipts",
  liveEffect(() =>
    Effect.gen(function* () {
      assert.match(
        yield* manageHistory(owner, { _tag: "Sources" }),
        any.arrayWith(
          {
            id: source,
            project,
            machine,
            active: true,
            tool: "codex",
            repository: "remote:example.test/pond",
          },
          { id: local, active: true, tool: "codex", repository: "root:abcd1234" },
          { id: missing, active: false, repository: null },
        ),
      );
      assert.match(yield* readHistory({ owner, projects: "all" }, { _tag: "Session", session }), {
        session: {
          project: assigned,
          importProject: project,
          source,
          machine,
          tool: "codex",
          nativeSession: NativeSessionId.make(session),
          incomplete: true,
        },
        events: [{ event: { body: "/pond" } }],
      });
      assert.deepEqual(yield* manageHistory(owner, { _tag: "Receipts" }), [
        { owner, session: deleted },
      ]);
    }).pipe(Effect.provide(upgrade)),
  ),
);
