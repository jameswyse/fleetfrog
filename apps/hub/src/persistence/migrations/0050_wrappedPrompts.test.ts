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

interface StoredSession {
  readonly session: typeof SessionId.Type;
  readonly title: string;
  readonly started_at: Date;
  readonly active_at: Date;
  readonly responded_at?: Date;
  readonly prompts?: number;
  readonly source_tool?: string;
  readonly source_session?: string;
}

interface StoredEvent {
  readonly kind: string;
  readonly body?: string;
  readonly at?: Date;
  readonly call?: string;
  readonly name?: string;
  readonly sourceTitle?: string;
}

const upgrade = upgradedTestDatabase(
  "0050_wrappedPrompts",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;

    const store = Effect.fnUntraced(function* (
      header: StoredSession,
      events: Array.NonEmptyReadonlyArray<StoredEvent>,
    ) {
      const { session } = header;

      yield* sql`insert into history_sessions ${sql.insert({
        owner,
        machine: "shed",
        events: events.length,
        target: events.length,
        ...header,
      })}`;
      yield* sql`insert into history_events ${sql.insert(
        Array.map(events, ({ body = null, ...details }, ordinal) => ({
          owner,
          session,
          ordinal,
          kind: details.kind,
          body,
          prompt: details.kind === "user",
          details: JSON.stringify(details),
        })),
      )}`;
      yield* sql`update history_sessions set read_events=events where session=${session}`;
    });

    yield* store(
      {
        session: starter,
        title: "Plan the orchard",
        started_at: minute(0),
        responded_at: minute(1),
        active_at: minute(30),
      },
      [
        { kind: "session", body: "/pond" },
        { kind: "user", body: "Plan the orchard" },
        { kind: "usage", at: minute(1) },
        { kind: "call", call: "1", name: "mcp__t3-code__orchestrator_capabilities", body: "{}" },
        {
          kind: "result",
          call: "1",
          body: JSON.stringify({ parentThreadId: "orchard", inheritedProviderInstanceId: "codex" }),
        },
      ],
    );
    yield* sql`insert into history_threads ${sql.insert({ owner, thread: "t3-code:orchard", session: starter })}`;

    const started = {
      title: "T3 code instructions",
      prompts: 1,
      started_at: minute(10),
      active_at: minute(12),
    };

    const grokTitle = `T3 Code thread:mcp%3Alaunch%3A${randomUUID()}`;

    yield* store(
      { ...started, session: deepseek, source_tool: "deepseek", source_session: randomUUID() },
      [
        { kind: "session", body: "/pond" },
        { kind: "user", body: wrappedForDeepSeek(sentFromThread("orchard", "Drain the pond")) },
      ],
    );
    yield* store(
      {
        ...started,
        session: grok,
        title: grokTitle,
        source_tool: "grok-build",
        source_session: randomUUID(),
      },
      [
        { kind: "session", body: "/pond", sourceTitle: grokTitle },
        { kind: "user", body: wrappedForGrok(sentFromThread("orchard", "Feed the fish")) },
      ],
    );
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
