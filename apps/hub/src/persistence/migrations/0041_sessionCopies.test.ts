import { randomUUID } from "node:crypto";

import { Array, Effect, Struct } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { SessionId } from "@fleetfrog/protocol/domain/history";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { CopyFinder } from "../../history/copies/copyFinder.ts";
import { readSessions } from "../../history/listSessions.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const newId = () => SessionId.make(randomUUID());
const earlier = newId();
const latest = newId();
const fork = newId();
const unfinished = newId();
const minute = (count: number) => new Date(Date.UTC(2026, 8, 1, 0, count)).toISOString();

const upgrade = upgradedTestDatabase(
  "0041_sessionCopies",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;

    const store = Effect.fnUntraced(function* (
      session: typeof SessionId.Type,
      replies: Array.NonEmptyReadonlyArray<string>,
      missing: number = 0,
    ) {
      yield* sql`insert into history_sessions ${sql.insert({
        owner,
        session,
        machine: "shed",
        source_tool: "claude-code",
        source_session: randomUUID(),
        events: replies.length,
        target: replies.length + missing,
        started_at: minute(0),
        active_at: minute(replies.length),
      })}`;
      yield* sql`insert into history_events ${sql.insert(
        Array.map(replies, (body, ordinal) => ({
          owner,
          session,
          ordinal,
          kind: "assistant",
          body,
          prompt: false,
          details: JSON.stringify({ kind: "assistant", at: minute(ordinal) }),
        })),
      )}`;
    });

    yield* store(earlier, ["Dig", "Fill"]);
    yield* store(latest, ["Dig", "Fill", "Plant"]);
    yield* store(fork, ["Dig", "Drain"]);
    yield* store(unfinished, ["Dig"], 1);
  }),
);

test(
  "an upgrade lists every session at once, then joins the copies collected before it",
  liveEffect(() =>
    Effect.gen(function* () {
      const listed = readSessions({ owner, projects: "all" }, {}).pipe(
        Effect.map(({ sessions }) =>
          sessions
            .map(Struct.pick(["session", "conversation"]))
            .toSorted((a, b) => a.session.localeCompare(b.session)),
        ),
      );

      const alone = (session: typeof SessionId.Type) => ({ session, conversation: session });

      const sorted = (rows: ReadonlyArray<ReturnType<typeof alone>>) =>
        rows.toSorted((a, b) => a.session.localeCompare(b.session));

      assert.deepEqual(yield* listed, sorted([earlier, latest, fork, unfinished].map(alone)));

      yield* CopyFinder.use(({ findCopies }) => findCopies).pipe(Effect.provide(CopyFinder.layer));

      assert.deepEqual(
        yield* listed,
        sorted([{ session: latest, conversation: earlier }, alone(fork), alone(unfinished)]),
      );
    }).pipe(Effect.provide(upgrade)),
  ),
);
