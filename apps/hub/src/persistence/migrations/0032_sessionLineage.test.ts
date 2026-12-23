import { randomUUID } from "node:crypto";

import { Array, Effect, Layer, Struct } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { SessionId } from "@fleetfrog/protocol/domain/history";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { readSessions } from "../../history/listSessions.ts";
import { SessionDescriber } from "../../history/sessionDescriber.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const newId = () => SessionId.make(randomUUID());
const starter = newId();
const child = newId();
const subagent = newId();
const untouched = newId();
const reuploading = newId();

const plugins = "<recommended_plugins>\n- pond\n</recommended_plugins>";

const instructions =
  "# AGENTS.md instructions for /pond\n\n<INSTRUCTIONS>\nBe kind.\n</INSTRUCTIONS>";

const environment = "<environment_context>\n<cwd>/pond</cwd>\n</environment_context>";

const upgrade = upgradedTestDatabase(
  "0032_sessionLineage",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;

    const store = Effect.fnUntraced(function* (
      {
        session,
        parent = null,
        title,
        minutes,
      }: {
        readonly session: typeof SessionId.Type;
        readonly parent?: typeof SessionId.Type | null;
        readonly title: string | null;
        readonly minutes: readonly [number, number];
      },
      events: Array.NonEmptyReadonlyArray<readonly [string, string | null, object?]>,
    ) {
      const [startedAt, activeAt] = minutes.map(
        (minute) => new Date(Date.UTC(2026, 8, 1, 0, minute)),
      );

      const prompts = events.filter(([kind]) => kind === "user").length;

      yield* sql`insert into history_sessions ${sql.insert({
        owner,
        session,
        parent,
        title,
        prompts,
        machine: "shed",
        events: events.length,
        target: events.length,
        started_at: startedAt,
        active_at: activeAt,
      })}`;
      yield* sql`insert into history_events ${sql.insert(
        Array.map(events, ([kind, body, details = {}], ordinal) => ({
          owner,
          session,
          ordinal,
          kind,
          body,
          prompt: kind === "user",
          details: JSON.stringify({ kind, at: null, model: null, turn: null, ...details }),
        })),
      )}`;
    });

    yield* store({ session: starter, title: "Plan the orchard. Then stop.", minutes: [0, 30] }, [
      ["session", "/pond"],
      ["user", "Plan the orchard. Then stop."],
      ["usage", null, { at: "2026-09-01T00:01:00Z" }],
      ["call", "{}", { call: "one", name: "mcp__t3-code__t3_thread_list" }],
      ["result", '{"threads":[],"currentThreadId":"orchard"}', { call: "one" }],
    ]);
    yield* store(
      { session: child, title: "[T3 Code: the agent in T3 thread…", minutes: [10, 12] },
      [
        ["session", "/pond"],
        [
          "user",
          '[T3 Code: the agent in T3 thread "orchard" sent this message, not the user.]\n\nInspect the pump.\n\nBe brief.',
        ],
      ],
    );
    yield* store(
      {
        session: subagent,
        parent: starter,
        title: "<recommended_plugins> - pond",
        minutes: [5, 6],
      },
      [
        ["session", "/pond"],
        ["user", `${plugins}\n${instructions}\n${environment}`],
        ["user", "Count the fish"],
      ],
    );
    yield* store({ session: reuploading, title: null, minutes: [2, 3] }, [
      ["session", "/pond"],
      ["user", "Feed the fish"],
      ["user", plugins],
    ]);
    yield* sql`update history_sessions set events=2,prompts=1 where session=${reuploading}`;
    yield* store({ session: untouched, title: "<recommended_plugins>…", minutes: [1, 2] }, [
      ["session", "/pond"],
      ["user", `${plugins} is what I see. Why?`],
    ]);
  }),
);

test(
  "stored sessions are given titles and starters without being collected again",
  liveEffect(() =>
    Effect.gen(function* () {
      const { describeUnread } = yield* SessionDescriber;
      yield* describeUnread;
      const { sessions } = yield* readSessions({ owner, projects: "all" }, {});
      const fromStarter = { session: starter, title: "Plan the orchard. Then stop" };

      assert.deepEqual(
        sessions.map(Struct.pick(["session", "title", "prompts", "startedBy", "started"])),
        [
          {
            session: child,
            title: "Inspect the pump",
            prompts: 1,
            startedBy: { kind: "app", ...fromStarter },
            started: 0,
          },
          {
            session: subagent,
            title: "Count the fish",
            prompts: 1,
            startedBy: { kind: "subagent", ...fromStarter },
            started: 0,
          },
          {
            session: reuploading,
            title: "Feed the fish",
            prompts: 1,
            startedBy: null,
            started: 0,
          },
          {
            session: untouched,
            title: "is what I see. Why?",
            prompts: 1,
            startedBy: null,
            started: 0,
          },
          { ...fromStarter, prompts: 1, startedBy: null, started: 2 },
        ],
      );
    }).pipe(Effect.provide(SessionDescriber.layer.pipe(Layer.provideMerge(upgrade)))),
  ),
);
