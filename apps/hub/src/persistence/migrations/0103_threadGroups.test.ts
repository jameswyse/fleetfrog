import { randomUUID } from "node:crypto";

import { Array, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { SessionId } from "@fleetfrog/protocol/domain/history";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { handedOver, sentFromThread } from "../../history/apps/testT3Prompts.ts";
import { readSessions } from "../../history/listSessions.ts";
import { SessionDescriber } from "../../history/sessionDescriber.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const newSession = () => SessionId.make(randomUUID());

const before = newSession();
const after = newSession();
const planting = newSession();
const helper = newSession();
const draining = newSession();
const moved = newSession();
const weeding = newSession();
const time = (minute: number) => new Date(Date.UTC(2026, 11, 1, 0, minute));

interface Stored {
  readonly session: typeof SessionId.Type;
  readonly from: number;
  readonly until: number;
  readonly request: string;
  readonly calls?: ReadonlyArray<{
    readonly name: string;
    readonly body: string;
    readonly result: string;
  }>;
  readonly startedBy?: typeof SessionId.Type;
  readonly sender?: string;
}

interface StoredEvent {
  readonly kind: string;
  readonly body: string | null;
  readonly at?: string;
  readonly call?: string;
  readonly name?: string;
}

const stored: ReadonlyArray<Stored> = [
  {
    session: before,
    from: 0,
    until: 20,
    request: "Plan the orchard",
    calls: [
      {
        name: "mcp__t3-code__t3_thread_list",
        body: "{}",
        result: '{"threads":[],"currentThreadId":"orchard"}',
      },
    ],
  },
  { session: after, from: 30, until: 60, request: handedOver("orchard", 4) },
  {
    session: planting,
    from: 40,
    until: 45,
    request: sentFromThread("orchard", "Plant the trees"),
    sender: "t3-code:orchard",
    startedBy: before,
  },
  {
    session: helper,
    from: 0,
    until: 50,
    request: "Drain the pond",
    calls: [
      {
        name: "exec",
        body: 'text(await eval(load("t3"))("t3_thread_update", { action: "rename", title: "Drain the pond" }))',
        result: '{"threadId":"pond","action":"rename"}',
      },
    ],
  },
  {
    session: draining,
    from: 10,
    until: 15,
    request: sentFromThread("pond", "Open the valve"),
    sender: "t3-code:pond",
  },
  {
    session: moved,
    from: 2,
    until: 10,
    request: "Mow the meadow",
    calls: [
      {
        name: "mcp__t3-code__t3_thread_list",
        body: "{}",
        result: '{"threads":[],"currentThreadId":"meadow"}',
      },
      {
        name: "exec",
        body: 'text(await eval(load("t3"))("t3_thread_list", { limit: 5 }))',
        result: '{"threads":[],"currentThreadId":"hedge"}',
      },
    ],
  },
  {
    session: weeding,
    from: 5,
    until: 8,
    request: sentFromThread("hedge", "Pull the weeds"),
    sender: "t3-code:hedge",
  },
];

const upgrade = upgradedTestDatabase(
  "0103",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;

    for (const { session, from, until, request, calls = [], startedBy, sender } of stored) {
      const at = time(from + 1).toISOString();

      const events: Array.NonEmptyReadonlyArray<StoredEvent> = [
        { kind: "session", body: "/pond" },
        { kind: "user", body: request },
        { kind: "usage", body: null, at },
        ...calls.flatMap(({ name, body, result }, call) => [
          { kind: "call", body, call: String(call), name },
          { kind: "result", body: result, call: String(call) },
        ]),
      ];

      yield* sql`insert into history_sessions ${sql.insert({
        owner,
        session,
        machine: "shed",
        events: events.length,
        target: events.length,
        read_events: events.length,
        started_at: time(from),
        active_at: time(until),
        responded_at: at,
        sender: sender ?? null,
        started_by: startedBy ?? null,
      })}`;
      yield* sql`insert into history_events ${sql.insert(
        Array.map(events, ({ body, ...details }, ordinal) => ({
          owner,
          session,
          ordinal,
          kind: details.kind,
          body,
          prompt: details.kind === "user",
          details: JSON.stringify(details),
        })),
      )}`;
    }

    const proven = { owner, calls: ["0"], named_at: 4, current: true };

    yield* sql`insert into history_threads ${sql.insert([
      { ...proven, thread: "t3-code:orchard", session: before },
      { ...proven, thread: "t3-code:meadow", session: moved },
    ])}`;
  }),
);

test(
  "sessions stored before the upgrade are grouped by the thread they ran in",
  liveEffect(() =>
    Effect.gen(function* () {
      const { describeUnread } = yield* SessionDescriber;

      const beneath = (startedBy: typeof SessionId.Type | null) =>
        readSessions({ owner, projects: "all" }, { startedBy }).pipe(
          Effect.map(({ sessions }) => sessions.map(({ session }) => session)),
        );

      yield* describeUnread;

      assert.deepEqual(yield* beneath(null), [after, moved, helper]);
      assert.deepEqual(yield* beneath(after), [planting, before]);
      assert.deepEqual(yield* beneath(before), []);
      assert.deepEqual(yield* beneath(helper), [draining]);
      assert.deepEqual(yield* beneath(moved), [weeding]);
    }).pipe(Effect.provide(SessionDescriber.layer.pipe(Layer.provideMerge(upgrade)))),
  ),
);
