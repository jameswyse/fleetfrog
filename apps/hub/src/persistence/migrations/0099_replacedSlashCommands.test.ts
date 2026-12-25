import { randomUUID } from "node:crypto";

import { Array, DateTime, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { SessionId } from "@fleetfrog/protocol/domain/history";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { readSessions } from "../../history/listSessions.ts";
import { TranscriptReplacer } from "../../history/replacements/transcriptReplacer.ts";
import { SessionDescriber } from "../../history/sessionDescriber.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const recorded = DateTime.makeUnsafe("2026-12-01T00:00:00.000Z");
const partReceived = SessionId.make(randomUUID());

const review =
  "<command-message>review</command-message>\n<command-name>/review</command-name>\n<command-args>the import</command-args>";

const transcript = [
  { kind: "session", body: "/pond", slashCommand: false },
  { kind: "user", body: review, slashCommand: true },
  { kind: "assistant", body: "The import looks right.", slashCommand: false },
] as const;

const events = transcript.length;

const upgrade = upgradedTestDatabase(
  "0099",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;

    const addTranscript = Effect.fnUntraced(function* (options: {
      readonly session: typeof SessionId.Type;
      readonly table: "history_events" | "history_replacement_events";
      readonly corrected: boolean;
    }) {
      const { session, table, corrected } = options;

      yield* sql`insert into ${sql(table)} ${sql.insert(
        Array.map(transcript, ({ kind, body, slashCommand }, ordinal) => ({
          owner,
          session,
          ordinal,
          kind,
          body,
          prompt: slashCommand && corrected,
          details: JSON.stringify({ kind }),
        })),
      )}`;
    });

    const addSession = Effect.fnUntraced(function* (
      session: typeof SessionId.Type,
      { replaced, minutesAgo }: { readonly replaced: number; readonly minutesAgo: number },
    ) {
      const at = DateTime.toDateUtc(DateTime.subtract(recorded, { minutes: minutesAgo }));
      const corrected = replaced === 0;

      yield* sql`insert into history_sessions ${sql.insert({
        owner,
        session,
        machine: "shed",
        prompts: corrected ? 1 : 0,
        events,
        target: events,
        replaced,
        started_at: at,
        active_at: at,
      })}`;
      yield* addTranscript({ session, table: "history_events", corrected });

      return at;
    });

    const stage = Effect.fnUntraced(function* (
      session: typeof SessionId.Type,
      { received, minutesAgo }: { readonly received: number; readonly minutesAgo: number },
    ) {
      const at = yield* addSession(session, { replaced: 0, minutesAgo });

      yield* sql`insert into history_replacements ${sql.insert({
        owner,
        session,
        prompts: 0,
        events: received,
        target: events,
        started_at: at,
        active_at: at,
      })}`;
      yield* addTranscript({
        session,
        table: "history_replacement_events",
        corrected: false,
      });
    });

    yield* stage(SessionId.make(randomUUID()), { received: events, minutesAgo: 1 });
    yield* stage(partReceived, { received: 2, minutesAgo: 2 });
    yield* addSession(SessionId.make(randomUUID()), { replaced: 1, minutesAgo: 3 });
    yield* sql`update history_sessions set read_events=events`;
  }),
);

test(
  "a transcript that was being read again during an upgrade keeps its slash commands as prompts",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const { finishAndTidy } = yield* TranscriptReplacer;
      const { describeUnread } = yield* SessionDescriber;

      yield* sql`update history_replacements set events=target where session=${partReceived}`;
      yield* finishAndTidy;
      yield* describeUnread;

      const { sessions } = yield* readSessions({ owner, projects: "all" }, {});

      assert.deepEqual(
        sessions.map(({ title, prompts }) => [title, prompts]),
        [
          ["/review the import", 1],
          ["/review the import", 1],
          ["/review the import", 1],
        ],
      );
      assert.deepEqual(yield* sql`select session from history_replacements`, []);
    }).pipe(
      Effect.provide(
        Layer.merge(SessionDescriber.layer, TranscriptReplacer.layer).pipe(
          Layer.provideMerge(upgrade),
        ),
      ),
    ),
  ),
);
