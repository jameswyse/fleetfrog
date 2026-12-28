import { randomUUID } from "node:crypto";

import { Array, Effect, Schema, Struct } from "effect";
import { SqlClient } from "effect/sql";
import { assert } from "ubqtest";

import { Event, SessionId, SubagentId } from "@fleetfrog/protocol/domain/history";
import { UserId } from "@fleetfrog/protocol/domain/user";

import { promptText, summarise } from "./sessionSummary.ts";
import { setup } from "./testHistory.ts";

import type { HistoryTool } from "@fleetfrog/protocol/domain/history";

export const workshop = randomUUID();
export const helper = SubagentId.make("helper");

export interface RecordedSession {
  readonly owner?: UserId;
  readonly project?: string | null;
  readonly machine?: string;
  readonly tool?: HistoryTool;
  readonly at?: string | null;
  readonly events?: readonly Schema.JsonObject[];
  readonly parent?: typeof SessionId.Type;
  readonly repository?: string | null;
}

const unknown = { at: null, turn: null, model: null };
const blank = { startedAt: null, activeAt: null, prompts: 0, reply: null };
const decodeEvents = Schema.decodeUnknownSync(Schema.NonEmptyArray(Event));

export const sessionLibrary = Effect.gen(function* () {
  const hub = yield* setup;
  const { database, reader, project, create, editor, owner, rpc } = hub;
  const otherProject = randomUUID();
  yield* create(otherProject, editor.client, "remote:example.test/pond");

  const seed = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
    effect.pipe(Effect.provide(database));

  const [account] = yield* seed(
    SqlClient.SqlClient.use((sql) => sql`select owner from project_grants where id=${reader.id}`),
  );

  assert(account);

  const record = Effect.fnUntraced(function* (
    sessions: Array.NonEmptyReadonlyArray<RecordedSession>,
  ) {
    const sql = yield* SqlClient.SqlClient;

    const saved = Array.map(sessions, (session) => {
      const id = SessionId.make(randomUUID());
      const { owner: holder = account.owner, at = null, events = [], parent = null } = session;

      const all = decodeEvents(
        [{ kind: "session", body: "/pond", at }, ...events].map((event) =>
          Struct.assign(unknown, event),
        ),
      );

      const { startedAt, activeAt, prompts, reply } = summarise(blank, all);

      return {
        id,
        header: {
          owner: holder,
          session: id,
          project: session.project === undefined ? project : session.project,
          machine: session.machine ?? workshop,
          source_tool: session.tool === "codex" ? null : (session.tool ?? null),
          source_session: session.tool && session.tool !== "codex" ? randomUUID() : null,
          events: all.length,
          target: all.length,
          folder: "/pond",
          repository:
            session.repository === undefined ? "remote:example.test/pond" : session.repository,
          subagent: parent && helper,
          parent,
          started_at: startedAt,
          active_at: activeAt,
          prompts,
          reply,
        },
        events: all.map((event, ordinal) => ({
          owner: holder,
          session: id,
          ordinal,
          kind: event.kind,
          body: "body" in event ? event.body : null,
          prompt: promptText(event) !== "",
          details: JSON.stringify(event, (key, value: unknown) =>
            key === "body" ? undefined : value,
          ),
        })),
      };
    });

    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`insert into history_sessions ${sql.insert(Array.map(saved, ({ header }) => header))}`;

        for (const rows of Array.chunksOf(
          saved.flatMap(({ events }) => events),
          2000,
        )) {
          yield* sql`insert into history_events ${sql.insert(rows)}`;
        }
      }),
    );

    yield* hub.describer.describeUnread;

    return Array.map(saved, ({ id }) => id);
  }, seed);

  const limitReader = Effect.fnUntraced(function* (projects: readonly string[]) {
    const change = {
      _tag: "Update",
      id: reader.id,
      revision: 2,
      label: "Planner",
      projects,
      historyRead: true,
    };

    assert.equal((yield* rpc(owner, change)).outcome, "Success");
  });

  return { ...hub, account: UserId.make(String(account.owner)), otherProject, record, limitReader };
});
