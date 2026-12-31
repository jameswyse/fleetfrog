import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { SaveWriters } from "../../history/saveWriters.ts";
import { readItem, readItems } from "../../library/readLibrary.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const session = randomUUID();
const plan = randomUUID();
const report = randomUUID();
const savedAt = "2026-09-01T10:00:00Z";
const archivedAt = "2026-09-01T11:00:00Z";

const upgrade = upgradedTestDatabase(
  "0072_libraryArchives",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;

    for (const [item, title] of [
      [plan, "Irrigation plan for the orchard"],
      [report, "Report on the pump's lid"],
    ] as const) {
      const save = randomUUID();
      yield* sql`insert into library_items(id,owner,title,last_version) values (${item},${owner},${title},1)`;
      yield* sql`insert into library_versions
        (save_id,item_id,number,expected,request,new_title,kind,lead,saved_by,started_at,saved_at)
        values (${save},${item},1,0,'request',${title},'document',0,gen_random_uuid(),${savedAt},${savedAt})`;
      yield* sql`insert into library_files(save_id,position,path,size,sha256,received)
        values (${save},0,'notes.md',3,'abc',true)`;
    }

    yield* sql`insert into history_sessions ${sql.insert({
      owner,
      session,
      machine: "shed",
      source_tool: "claude-code",
      source_session: randomUUID(),
      events: 2,
      target: 2,
      read_events: 2,
      started_at: savedAt,
      active_at: archivedAt,
    })}`;

    const calls = [
      { at: savedAt, name: "library-save", body: { title: "Report on the pump's lid" } },
      { at: archivedAt, name: "library-archive", body: { tool: "library-archive", item: plan } },
    ];

    for (const [ordinal, { at, name, body }] of calls.entries()) {
      yield* sql`insert into history_events ${sql.insert({
        owner,
        session,
        ordinal,
        kind: "call",
        body: JSON.stringify(body),
        details: JSON.stringify({ kind: "call", at, call: name, name }),
      })}`;
    }
  }),
);

test(
  "items saved before an upgrade stay current, keep their sessions and can be archived after it",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const sort = { by: "title", descending: false } as const;

      const before = yield* readItems({ sort });
      assert.match(before, { items: [{ item: plan }, { item: report }], archived: 0 });

      yield* sql`update library_items set archived_at=${archivedAt} where id=${plan}`;
      yield* sql`insert into library_archives(item_id,archived_by) values (${plan},gen_random_uuid())`;
      yield* SaveWriters.use(({ findWriters }) => findWriters).pipe(
        Effect.provide(SaveWriters.layer),
      );

      assert.match(yield* readItems({ sort }), {
        items: [{ item: report, source: { session } }],
        archived: 1,
      });
      assert.match(yield* readItem({ item: plan }), { archived: { source: { session, from: 1 } } });
    }).pipe(
      Effect.provideService(
        CurrentCaller,
        CurrentCaller.of({
          _tag: "Owner",
          role: "admin",
          owner,
          projects: Effect.succeed("all"),
          history: Effect.succeed("all"),
          write: Effect.void,
        }),
      ),
      Effect.provide(upgrade),
    ),
  ),
);
