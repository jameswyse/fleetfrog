import { randomUUID } from "node:crypto";

import { Array, DateTime, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { SessionId } from "@fleetfrog/protocol/domain/history";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { readSessions } from "../../history/listSessions.ts";
import { SessionDescriber } from "../../history/sessionDescriber.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const recorded = DateTime.makeUnsafe("2026-12-01T00:00:00.000Z");

const stored: ReadonlyArray<{
  readonly title: string | null;
  readonly prompts: number;
  readonly messages: Array.NonEmptyReadonlyArray<string>;
}> = [
  {
    title: null,
    prompts: 0,
    messages: [
      "<command-message>review</command-message>\n<command-name>/review</command-name>\n<command-args>the import</command-args>",
    ],
  },
  {
    title: "Look hardest at the quotes",
    prompts: 1,
    messages: [
      "<command-message>review</command-message>\n<command-name>/review</command-name>\nLook hardest at the quotes",
    ],
  },
  {
    title: "Plan the orchard",
    prompts: 1,
    messages: [
      "<command-name>/clear</command-name>\n<command-message>clear</command-message>",
      "Plan the orchard",
    ],
  },
];

const upgrade = upgradedTestDatabase(
  "9000",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;

    for (const [index, { title, prompts, messages }] of stored.entries()) {
      const session = SessionId.make(randomUUID());
      const events = messages.length + 1;
      const at = DateTime.toDateUtc(DateTime.subtract(recorded, { minutes: index }));

      yield* sql`insert into history_sessions ${sql.insert({
        owner,
        session,
        machine: "shed",
        title,
        prompts,
        events,
        target: events,
        started_at: at,
        active_at: at,
      })}`;
      yield* sql`insert into history_events ${sql.insert(
        Array.map(Array.prepend(messages, "/pond"), (body, ordinal) => ({
          owner,
          session,
          ordinal,
          kind: ordinal === 0 ? "session" : "user",
          body,
          prompt: body.endsWith(title ?? "none"),
          details: JSON.stringify({ kind: ordinal === 0 ? "session" : "user" }),
        })),
      )}`;
    }

    yield* sql`update history_sessions set read_events=events`;
  }),
);

test(
  "a slash command recorded before the upgrade becomes a prompt, and gives its session a title",
  liveEffect(() =>
    Effect.gen(function* () {
      const { describeUnread } = yield* SessionDescriber;
      yield* describeUnread;
      const { sessions } = yield* readSessions({ owner, projects: "all" }, {});

      assert.deepEqual(
        sessions.map(({ title, prompts }) => [title, prompts]),
        [
          ["/review the import", 1],
          ["/review Look hardest at the quotes", 1],
          ["Plan the orchard", 1],
        ],
      );
    }).pipe(Effect.provide(SessionDescriber.layer.pipe(Layer.provideMerge(upgrade)))),
  ),
);
