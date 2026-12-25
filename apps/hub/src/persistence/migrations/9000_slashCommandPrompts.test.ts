import { randomUUID } from "node:crypto";

import { Array, DateTime, Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { SessionId } from "@fleetfrog/protocol/domain/history";
import { MachineId, MachineInfo } from "@fleetfrog/protocol/domain/machine";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { demoMachines } from "../../demo/demoFleetData.ts";
import { machineInfo } from "../../demo/demoWorld.ts";
import { readSessions } from "../../history/listSessions.ts";
import { SessionDescriber } from "../../history/sessionDescriber.ts";
import { JsonColumn } from "../database.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const machine = MachineId.make(randomUUID());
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
    const [spec] = demoMachines;
    assert(spec);

    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;
    yield* sql`insert into machines ${sql.insert({
      id: machine,
      owner,
      token_hash: "fixture",
      info_json: yield* Schema.encodeEffect(JsonColumn(MachineInfo))(
        machineInfo(spec, recorded, "1.2.0"),
      ),
      discovery_roots_json: "[]",
      paired_at: DateTime.formatIso(recorded),
      has_repositories: true,
      has_sessions: true,
    })}`;

    for (const [index, { title, prompts, messages }] of stored.entries()) {
      const session = SessionId.make(randomUUID());
      const events = messages.length + 1;
      const at = DateTime.toDateUtc(DateTime.subtract(recorded, { minutes: index }));

      yield* sql`insert into history_sessions ${sql.insert({
        owner,
        session,
        machine,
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
          prompt: body === "Plan the orchard",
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
          ["Plan the orchard", 1],
        ],
      );
    }).pipe(Effect.provide(SessionDescriber.layer.pipe(Layer.provideMerge(upgrade)))),
  ),
);
