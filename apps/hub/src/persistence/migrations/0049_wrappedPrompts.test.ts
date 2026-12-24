import { randomUUID } from "node:crypto";

import { Array, DateTime, Effect, Layer, Struct } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { SessionId } from "@fleetfrog/protocol/domain/history";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import {
  sentFromThread,
  wrappedForDeepSeek,
  wrappedForGrok,
} from "../../history/apps/testT3Prompts.ts";
import { readSessions } from "../../history/listSessions.ts";
import { SessionDescriber } from "../../history/sessionDescriber.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const starter = SessionId.make(randomUUID());
const deepseek = SessionId.make(randomUUID());
const grok = SessionId.make(randomUUID());

const minute = (value: number) =>
  DateTime.toDateUtc(DateTime.makeUnsafe({ year: 2026, month: 9, day: 1, minute: value }));

const upgrade = upgradedTestDatabase(
  "0049_wrappedPrompts",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;

    yield* sql`insert into history_sessions ${sql.insert({
      owner,
      session: starter,
      title: "Plan the orchard",
      machine: "shed",
      events: 1,
      target: 1,
      read_events: 1,
      started_at: minute(0),
      responded_at: minute(1),
      active_at: minute(30),
    })}`;
    yield* sql`insert into history_threads ${sql.insert({ owner, thread: "t3-code:orchard", session: starter })}`;

    const store = Effect.fnUntraced(function* (
      session: typeof SessionId.Type,
      tool: string,
      { prompt, title }: { prompt: string; title?: string },
    ) {
      const opening = title === undefined ? {} : { sourceTitle: title };

      const events = Array.make(
        { kind: "session", body: "/pond", details: { kind: "session", at: null, ...opening } },
        { kind: "user", body: prompt, details: { kind: "user", at: null } },
      );

      yield* sql`insert into history_sessions ${sql.insert({
        owner,
        session,
        title: title ?? "T3 code instructions",
        source_tool: tool,
        source_session: randomUUID(),
        prompts: 1,
        machine: "shed",
        events: events.length,
        target: events.length,
        started_at: minute(10),
        active_at: minute(12),
      })}`;
      yield* sql`insert into history_events ${sql.insert(
        Array.map(events, ({ kind, body, details }, ordinal) => ({
          owner,
          session,
          ordinal,
          kind,
          body,
          prompt: kind === "user",
          details: JSON.stringify(details),
        })),
      )}`;
      yield* sql`update history_sessions set read_events=events where session=${session}`;
    });

    yield* store(deepseek, "deepseek", {
      prompt: wrappedForDeepSeek(sentFromThread("orchard", "Drain the pond")),
    });
    yield* store(grok, "grok-build", {
      prompt: wrappedForGrok(sentFromThread("orchard", "Feed the fish")),
      title: `T3 Code thread:mcp%3Alaunch%3A${randomUUID()}`,
    });
  }),
);

test(
  "sessions already collected through T3 Code get the task as their title and sit beneath their starter",
  liveEffect(() =>
    Effect.gen(function* () {
      const { describeUnread } = yield* SessionDescriber;
      yield* describeUnread;
      const reader = { owner, projects: "all" } as const;
      const beneath = yield* readSessions(reader, { startedBy: starter });
      const top = yield* readSessions(reader, { startedBy: null });

      assert.deepEqual(
        new Map(beneath.sessions.map(({ session, title }) => [session, title])),
        new Map([
          [deepseek, "Drain the pond"],
          [grok, "Feed the fish"],
        ]),
      );
      assert.deepEqual(top.sessions.map(Struct.pick(["title", "started"])), [
        { title: "Plan the orchard", started: 2 },
      ]);
    }).pipe(Effect.provide(SessionDescriber.layer.pipe(Layer.provideMerge(upgrade)))),
  ),
);
