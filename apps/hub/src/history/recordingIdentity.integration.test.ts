import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { NativeSessionId, SessionId } from "@fleetfrog/protocol/domain/history";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import {
  approveClaude,
  folder,
  decodeApproval,
  setup,
  common,
  line,
  header,
  call,
  correction,
  counts,
  usage,
} from "./testHistory.ts";

const sharedSessionId = Effect.gen(function* () {
  const hub = yield* setup;
  const { history, machineId, position, key, reader, rpc, owner, project, database } = hub;
  const session = SessionId.make("4e193cb5-6dfa-47aa-9b58-12c8ef42903b");
  const recorded = SessionId.make("50794e31-78df-8967-8f34-014d5bfaab9f");
  const codex = { ...key, session };
  const claude = { ...(yield* approveClaude(hub)), session };

  const first = yield* history.append(machineId, {
    ...codex,
    position,
    target: 2,
    pieces: [header, call],
  });

  assert.equal(first._tag, "Position");
  assert.deepEqual(yield* history.position(machineId, claude), { _tag: "Position", position });
  const batch = { ...claude, position, target: 2, pieces: [header, correction] };
  const saved = yield* history.append(machineId, batch);
  assert.equal(saved._tag, "Position");
  assert.deepEqual(yield* history.append(machineId, batch), saved);
  assert.deepEqual(yield* history.position(machineId, claude), saved);

  const client = reader.client;

  return {
    history,
    machineId,
    position,
    key,
    client,
    rpc,
    owner,
    project,
    database,
    recorded,
    session,
    codex,
    batch,
    first,
  };
});

test(
  "Codex and Claude recordings with the same native UUID have separate searchable sessions",
  liveEffect(() =>
    Effect.gen(function* () {
      const { client, project, session, recorded } = yield* sharedSessionId;

      const listed = yield* client("Sessions", { project });
      assert.equal(listed.sessions.length, 2);
      assert.match(
        listed.sessions.find((item) => item.session === recorded),
        { tool: "claude-code" },
      );
      assert.match(
        listed.sessions.find((item) => item.session === session),
        { tool: "codex" },
      );
      assert.match((yield* client("Search", { text: "Corrected" })).hits, [
        { tool: "claude-code", session: recorded },
      ]);
      const read = yield* client("Session", { session: recorded });
      assert.match(read.session, {
        tool: "claude-code",
        nativeSession: NativeSessionId.make(session),
        incomplete: false,
      });
    }),
  ),
);

test(
  "a colliding Codex UUID cannot overwrite the Claude recording",
  liveEffect(() =>
    Effect.gen(function* () {
      const { client, recorded, history, machineId, codex, position } = yield* sharedSessionId;

      const read = yield* client("Session", { session: recorded });

      const colliding = { ...codex, session: recorded };
      assert.equal((yield* history.position(machineId, colliding))._tag, "Held");
      assert.equal(
        (yield* history.append(machineId, { ...colliding, position, pieces: [header], target: 4 }))
          ._tag,
        "Held",
      );
      assert.deepEqual(yield* client("Session", { session: recorded }), read);
    }),
  ),
);

test(
  "purging a Claude recording leaves the Codex recording with the same native UUID intact",
  liveEffect(() =>
    Effect.gen(function* () {
      const {
        history,
        machineId,
        client,
        rpc,
        owner,
        database,
        recorded,
        session,
        codex,
        batch,
        first,
      } = yield* sharedSessionId;

      const purge = yield* rpc(owner, { _tag: "Purge", session: recorded });
      assert.equal(purge.outcome, "Success");
      assert.match(purge.value, { session: recorded });
      assert.equal((yield* history.append(machineId, batch))._tag, "Held");
      assert.deepEqual((yield* client("Search", { text: "Corrected" })).hits, []);
      assert.match((yield* client("Search", { text: "--revision=1" })).hits, [
        { session, tool: "codex" },
      ]);
      assert.deepEqual(yield* history.position(machineId, codex), first);
      const receipts = yield* rpc(owner, { _tag: "Receipts" });
      assert.match(receipts.value, [{ session: recorded }]);
      yield* SqlClient.SqlClient.use((sql) =>
        Effect.gen(function* () {
          yield* sql`select purge_codex_session(owner,session) from history_sessions where purged`;
          assert.deepEqual(yield* sql`select claude_session from history_sessions where purged`, [
            { claude_session: null },
          ]);
        }),
      ).pipe(Effect.provide(database));
    }),
  ),
);

test(
  "deleting an account erases only that owner's copy of an imported session",
  liveEffect(() =>
    Effect.gen(function* () {
      const {
        rpc,
        signIn,
        grant,
        history,
        machineId,
        key,
        position,
        reader,
        users,
        sessions,
        database,
        approve,
        create,
      } = yield* setup;

      const other = yield* signIn("other");
      const otherGrant = yield* grant(other, "edit");
      const project = randomUUID();
      yield* create(project, otherGrant.client);
      const response = yield* rpc(other, { ...approve, project });

      const { source } = yield* decodeApproval(response.value);

      assert.equal(
        (yield* rpc(other, { _tag: "Permit", grant: otherGrant.id, read: true })).outcome,
        "Success",
      );
      const original = yield* history.source(machineId, { version: 3, source: key.source });
      assert(original && "owner" in original);

      const copy = (cwd: string, prompt: string, event: string) => [
        line({ ...common, kind: "session", body: cwd }),
        line({ ...common, kind: "user", body: prompt }),
        event,
        "unfinished",
      ];

      const start = { ...key, position, target: 4, pieces: copy(folder, "Which pump?", usage) };
      const otherFolder = folder + "/tools";
      const second = { ...start, source, pieces: copy(otherFolder, "Which lid?", correction) };

      assert.equal((yield* history.append(machineId, start))._tag, "Position");
      assert.equal((yield* history.append(machineId, second))._tag, "Position");
      assert.match((yield* reader.client("Sessions", {})).sessions, [
        { session: key.session, folder, preview: "Which pump?" },
      ]);
      assert.match((yield* otherGrant.client("Sessions", {})).sessions, [
        { session: key.session, folder: otherFolder, preview: "Which lid?" },
      ]);
      const read = { session: key.session };
      assert.equal((yield* reader.client("Session", read)).events.length, 3);
      assert.match(yield* reader.client("Usage", {}), [{ ...counts, unknown: 0 }]);
      const secondUsage = otherGrant.client("Usage", {});
      assert.match(yield* secondUsage, [{ project, input: null, unknown: 1 }]);
      yield* users.remove(original.owner, sessions.endForUser(original.owner));
      assert.equal((yield* Effect.flip(reader.client("Session", read)))._tag, "Denied");
      assert.equal(yield* history.source(machineId, { version: 3, source: key.source }), null);
      assert.equal((yield* otherGrant.client("Session", read)).events.length, 3);
      assert.match(yield* secondUsage, [{ project, input: null, unknown: 1 }]);

      const retained = yield* SqlClient.SqlClient.use(
        (sql) => sql`
   select 1 from history_sessions where owner=${original.owner}
   union all select 1 from history_parts where owner=${original.owner}
   union all select 1 from history_events where owner=${original.owner}
 `,
      ).pipe(Effect.provide(database));

      assert.deepEqual(retained, []);
    }),
  ),
);
