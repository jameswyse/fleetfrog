import { randomUUID } from "node:crypto";

import { Array, Effect, Layer, Struct } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { SessionId } from "@fleetfrog/protocol/domain/history";
import { defaultPreferences } from "@fleetfrog/protocol/domain/preferences";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { readSessions } from "../../history/listSessions.ts";
import { SessionDescriber } from "../../history/sessionDescriber.ts";
import { PreferencesStore } from "../../settings/preferencesStore.ts";
import { upgradedFleetView, upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const session = SessionId.make(randomUUID());

const oldFleet = { ...upgradedFleetView, hiddenColumns: [] };

const savedView = (hiddenColumns: readonly string[]) => ({
  ...defaultPreferences,
  fleet: oldFleet,
  sessions: { compact: true, hiddenColumns },
});

const views = [
  { saved: savedView(["active"]), hidden: ["started", "duration", "working"] },
  {
    saved: savedView(["machine", "active"]),
    hidden: ["machine", "started", "duration", "working"],
  },
  {
    saved: savedView(["started", "active"]),
    hidden: ["started", "active", "duration", "working"],
  },
  { saved: savedView([]), hidden: ["duration", "working"] },
].map((view) => ({ ...view, id: UserId.make(randomUUID()) }));

const owner = UserId.make(randomUUID());

const at = (minute: number) => `2026-09-01T10:0${minute}:00.000Z`;

const upgrade = upgradedTestDatabase(
  "0051_sessionActivityOrder",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    const users = [
      ...views.map(({ id, saved }) => ({ id, saved })),
      { id: owner, saved: { ...Struct.omit(defaultPreferences, ["sessions"]), fleet: oldFleet } },
    ];

    yield* Effect.forEach(
      users,
      ({ id, saved }) =>
        sql`insert into users ${sql.insert({
          id,
          email: `${id}@example.test`,
          display_name: "Owner",
          role: "admin",
          created_at: at(0),
          preferences_json: JSON.stringify(saved),
        })}`,
    );
    yield* sql`insert into settings(id,open_preferences_json)
      values (1,${JSON.stringify(savedView(["active"]))})`;

    yield* sql`insert into history_sessions ${sql.insert({
      owner,
      session,
      machine: "shed",
      events: 3,
      target: 3,
      read_events: 3,
      started_at: at(0),
      active_at: at(5),
    })}`;
    yield* sql`insert into history_events ${sql.insert(
      Array.map(
        [
          { kind: "session", body: "/pond", at: at(0) },
          { kind: "user", body: "Drain the pond", at: at(1) },
          { kind: "assistant", body: "Drained.", at: at(5) },
        ] as const,
        ({ kind, body, at: recorded }, ordinal) => ({
          owner,
          session,
          ordinal,
          kind,
          body,
          prompt: kind === "user",
          details: JSON.stringify({ kind, at: recorded }),
        }),
      ),
    )}`;
  }),
);

test(
  "an upgrade works out working time for stored sessions and hides only the new columns",
  liveEffect(() =>
    Effect.gen(function* () {
      yield* SessionDescriber.use(({ describeUnread }) => describeUnread);
      const { sessions } = yield* readSessions({ owner, projects: "all" }, {});
      assert.match(sessions, [{ session, worked: 240_000 }]);

      const { get } = yield* PreferencesStore;

      for (const { id, hidden } of views) {
        assert.deepEqual<unknown>((yield* get(id)).sessions, {
          order: "active",
          nested: true,
          compact: true,
          hiddenColumns: [...hidden, "agent"],
          columnOrder: [],
        });
      }

      assert.deepEqual((yield* get(null)).sessions.hiddenColumns, [
        "started",
        "duration",
        "working",
        "agent",
      ]);
      assert.deepEqual(yield* get(owner), { ...defaultPreferences, fleet: upgradedFleetView });
    }).pipe(
      Effect.provide(
        Layer.mergeAll(SessionDescriber.layer, PreferencesStore.layer).pipe(
          Layer.provideMerge(upgrade),
        ),
      ),
    ),
  ),
);
