import { randomUUID } from "node:crypto";

import { DateTime, Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { SessionId } from "@fleetfrog/protocol/domain/history";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { listReceipts } from "../../history/manageHistory.ts";
import { readSession } from "../../history/readHistory.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const project = randomUUID();
const codex = SessionId.make(randomUUID());
const claude = SessionId.make(randomUUID());
const native = randomUUID();
const undated = SessionId.make(randomUUID());
const purged = SessionId.make(randomUUID());

const details = (kind: string, at: string | null) =>
  JSON.stringify({ kind, at, turn: null, model: null });

const upgrade = upgradedTestDatabase(
  "0024_sessionCollection",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const source = randomUUID();
    yield* sql`insert into users(id,email,display_name,role,created_at) values
      (${randomUUID()},'member@example.test','Member','user','2026-01-01T00:00:00.000Z'),
      (${owner},'owner@example.test','Owner','admin','2026-01-02T00:00:00.000Z'),
      (${randomUUID()},'admin@example.test','Admin','admin','2026-01-03T00:00:00.000Z')`;
    yield* sql`insert into machines(id,token_hash,info_json,discovery_roots_json,paired_at)
      values ('shed','paired','{}','[]','2026-01-01T00:00:00.000Z')`;
    yield* sql`insert into history_sources(id,owner,machine,project,folder,conflicts,repository,tool)
      values (${source},${owner},'shed',${project},'/pond','{}','remote:example.test/pond','codex')`;
    yield* sql`insert into history_sessions(owner,session,project,source,machine,events,target,claude_session)
      values (${owner},${codex},${project},${source},'shed',5,5,null),
        (${owner},${claude},${project},${source},'shed',1,2,${native}),
        (${owner},${undated},${project},${source},'shed',0,1,null)`;

    for (const [session, ordinal, kind, body, at] of [
      [codex, 0, "session", "/pond", "2026-01-05T10:00:00.000Z"],
      [codex, 1, "user", "<environment_context>x</environment_context>", null],
      [codex, 2, "user", "Drain the pond", "2026-01-05T10:01:00.000Z"],
      [codex, 3, "assistant", "Draining", "2026-01-05T10:02:00.000Z"],
      [codex, 4, "user", "Thanks", "not a date"],
      [claude, 0, "session", "relative", "2026-01-06T10:00:00.000Z"],
    ] as const) {
      yield* sql`insert into history_events(owner,session,ordinal,kind,body,details)
        values (${owner},${session},${ordinal},${kind},${body},${details(kind, at)})`;
    }

    yield* sql`select purge_codex_session(${owner},${purged})`;
  }),
);

test(
  "an upgrade gives machines to the first admin and summarises stored sessions",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const at = (time: string) => DateTime.toDateUtc(DateTime.makeUnsafe(time));

      assert.deepEqual(
        yield* sql`select owner,uncollected_tools,session_counts_json from machines`,
        [{ owner, uncollected_tools: [], session_counts_json: null }],
      );
      assert.match(
        yield* sql`select session,tool,native_session,project,matched_project,required_projects,
            folder,repository,started_at,active_at,prompts,title,reply
          from retained_history_sessions order by started_at nulls last`,
        [
          {
            session: codex,
            tool: "codex",
            native_session: codex,
            project,
            matched_project: project,
            required_projects: [project],
            folder: "/pond",
            repository: "remote:example.test/pond",
            started_at: at("2026-01-05T10:00:00.000Z"),
            active_at: at("2026-01-05T10:02:00.000Z"),
            prompts: 2,
            title: "Drain the pond",
            reply: "Draining",
          },
          {
            session: claude,
            tool: "claude-code",
            native_session: native,
            folder: null,
            prompts: 0,
          },
          { session: undated, started_at: null, active_at: null, prompts: 0, title: null },
        ],
      );
      assert.match(
        yield* readSession({ owner, projects: [project] }, { _tag: "Session", session: codex }),
        { session: { events: 5, machine: "shed" } },
      );
      assert.deepEqual(yield* listReceipts(owner), [{ owner, session: purged }]);
    }).pipe(Effect.provide(upgrade)),
  ),
);
