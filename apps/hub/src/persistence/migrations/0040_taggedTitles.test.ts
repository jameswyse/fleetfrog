import { randomUUID } from "node:crypto";

import { Array, DateTime, Effect, Layer, Struct } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { SessionId } from "@fleetfrog/protocol/domain/history";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { readSessions } from "../../history/listSessions.ts";
import { SessionDescriber } from "../../history/sessionDescriber.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const tagged = SessionId.make(randomUUID());
const followed = SessionId.make(randomUUID());
const plain = SessionId.make(randomUUID());

const upgrade = upgradedTestDatabase(
  "0040_taggedTitles",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;

    const store = Effect.fnUntraced(function* (
      session: typeof SessionId.Type,
      {
        title,
        prompt,
        minute,
        sourceTitle,
      }: { title: string; prompt: string; minute: number; sourceTitle?: string },
    ) {
      const bodies = Array.make(["session", "/pond"], ["user", prompt]);
      const at = DateTime.toDateUtc(DateTime.makeUnsafe({ year: 2026, month: 9, day: 1, minute }));

      yield* sql`insert into history_sessions ${sql.insert({
        owner,
        session,
        title,
        prompts: 1,
        machine: "shed",
        events: bodies.length,
        target: bodies.length,
        started_at: at,
        active_at: at,
      })}`;
      yield* sql`insert into history_events ${sql.insert(
        Array.map(bodies, ([kind, body], ordinal) => ({
          owner,
          session,
          ordinal,
          kind,
          body,
          prompt: kind === "user",
          details: JSON.stringify({
            kind,
            at: null,
            model: null,
            turn: null,
            ...(kind === "session" && { sourceTitle }),
          }),
        })),
      )}`;
      yield* sql`update history_sessions set read_events=events,title=${title}
        where session=${session}`;
    });

    yield* store(tagged, {
      title: '<t3_context> <thread id="pump">',
      prompt:
        '<t3_context>\n<thread id="pump">Pump notes</thread>\n</t3_context>\n\nDrain the pond.',
      minute: 2,
    });
    yield* store(followed, {
      title: "Check the pump <pasted_content> 40 l/min",
      prompt: "Check the pump\n<pasted_content>\n40 l/min\n</pasted_content>",
      minute: 3,
    });
    yield* store(plain, {
      title: "A title already given",
      prompt: "Feed the fish.",
      minute: 1,
      sourceTitle: "A title already given",
    });
  }),
);

test(
  "a stored title that holds a tag becomes the person's own words",
  liveEffect(() =>
    Effect.gen(function* () {
      const { describeUnread } = yield* SessionDescriber;
      yield* describeUnread;
      const { sessions } = yield* readSessions({ owner, projects: "all" }, {});

      assert.deepEqual(sessions.map(Struct.pick(["session", "title"])), [
        { session: followed, title: "Check the pump" },
        { session: tagged, title: "Drain the pond" },
        { session: plain, title: "A title already given" },
      ]);
    }).pipe(Effect.provide(SessionDescriber.layer.pipe(Layer.provideMerge(upgrade)))),
  ),
);
