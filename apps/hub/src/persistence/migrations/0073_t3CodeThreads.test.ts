import { randomUUID } from "node:crypto";

import { Array, DateTime, Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { SessionId } from "@fleetfrog/protocol/domain/history";
import { MachineId, MachineInfo } from "@fleetfrog/protocol/domain/machine";
import { T3CodeTurn, T3ThreadAnswer } from "@fleetfrog/protocol/domain/t3Code";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { demoMachines } from "../../demo/demoFleetData.ts";
import { machineInfo } from "../../demo/demoWorld.ts";
import { answerT3Code } from "../../history/apps/t3CodeThreads.ts";
import { readSessions } from "../../history/listSessions.ts";
import { SessionDescriber } from "../../history/sessionDescriber.ts";
import { MachineStore } from "../../machines/machineStore.ts";
import { JsonColumn } from "../database.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const machine = MachineId.make(randomUUID());
const session = SessionId.make(randomUUID());
const recorded = DateTime.makeUnsafe("2026-12-01T00:00:00.000Z");

interface StoredEvent {
  readonly kind: string;
  readonly body: string;
  readonly call?: string;
  readonly name?: string;
}

const events: Array.NonEmptyReadonlyArray<StoredEvent> = [
  { kind: "session", body: "/pond" },
  { kind: "user", body: "Plan the orchard" },
  { kind: "call", body: "{}", call: "1", name: "mcp__t3-code__t3_thread_list" },
  { kind: "result", body: '{"threads":[],"currentThreadId":"orchard"}', call: "1" },
];

const upgrade = upgradedTestDatabase(
  "0073",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const [spec] = demoMachines;
    assert(spec);
    const at = DateTime.toDateUtc(recorded);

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
    yield* sql`insert into history_sessions ${sql.insert({
      owner,
      session,
      machine,
      title: "Plan the orchard",
      events: 4,
      target: 4,
      started_at: at,
      active_at: at,
    })}`;
    yield* sql`insert into history_events ${sql.insert(
      Array.map(events, ({ kind, body, ...details }, ordinal) => ({
        owner,
        session,
        ordinal,
        kind,
        body,
        prompt: kind === "user",
        details: JSON.stringify({ kind, ...details }),
      })),
    )}`;
    yield* sql`insert into history_threads ${sql.insert({ owner, thread: "t3-code:orchard", session })}`;
    yield* sql`update history_sessions set read_events=events`;
  }),
);

test(
  "a session matched before the upgrade is asked about, and shows its thread's title",
  liveEffect(() =>
    Effect.gen(function* () {
      const { describeUnread } = yield* SessionDescriber;
      const { find } = yield* MachineStore;
      const report = { machine, version: "0.1.18" };

      const titles = readSessions({ owner, projects: "all" }, {}).pipe(
        Effect.map(({ sessions }) => sessions.map(({ title }) => title)),
      );

      assert.deepEqual(yield* titles, ["Plan the orchard"]);
      assert.equal((yield* find(machine)).t3CodeVersion, null);
      yield* describeUnread;
      assert.deepEqual(
        yield* answerT3Code({ ...report, answer: undefined }),
        T3CodeTurn.cases.Read.make({ thread: "orchard", sessions: [{ tool: "codex", session }] }),
      );
      yield* answerT3Code({
        ...report,
        answer: T3ThreadAnswer.cases.Read.make({
          thread: "orchard",
          title: "Prune the orchard",
          link: null,
        }),
      });
      assert.deepEqual(yield* titles, ["Prune the orchard"]);
    }).pipe(
      Effect.provide(
        Layer.merge(SessionDescriber.layer, MachineStore.layer).pipe(Layer.provideMerge(upgrade)),
      ),
    ),
  ),
);
