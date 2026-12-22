import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { SessionId } from "@fleetfrog/protocol/domain/history";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { readSessions } from "../../history/listSessions.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const long = SessionId.make(randomUUID());
const short = SessionId.make(randomUUID());
const sentence = "Prune every apple tree in the orchard before spring. ";
const words = sentence.repeat(4);
const shortened = sentence.repeat(3) + "Prune every apple…";

const upgrade = upgradedTestDatabase(
  "0029_sessionExcerpts",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;
    yield* sql`insert into history_sessions(owner,session,machine,events,target,title,reply) values
      (${owner},${long},'shed',1,1,${words.slice(0, 180)},${"🍐".repeat(180)}),
      (${owner},${short},'shed',1,1,'Drain the pond',null)`;
  }),
);

test(
  "an upgrade marks stored titles and replies that were cut short",
  liveEffect(() =>
    Effect.gen(function* () {
      const { sessions } = yield* readSessions({ owner, projects: "all" }, { subagents: false });

      assert.deepEqual(
        new Map(sessions.map(({ session, title, reply }) => [session, { title, reply }])),
        new Map([
          [long, { title: shortened, reply: "🍐".repeat(179) + "…" }],
          [short, { title: "Drain the pond", reply: null }],
        ]),
      );
    }).pipe(Effect.provide(upgrade)),
  ),
);
