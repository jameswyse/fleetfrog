import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { setup, header } from "./testHistory.ts";
import { sessionLibrary } from "./testSessions.ts";

const purgedSession = Effect.gen(function* () {
  const hub = yield* setup;
  const { owner, rpc, key } = hub;
  const purge = { _tag: "Purge", session: key.session, otherCopies: 0 };
  const count = { _tag: "PurgeCount" };
  const first = yield* rpc(owner, purge);
  assert.equal(first.outcome, "Success");

  return { ...hub, count };
});

test(
  "retrying a purge returns the same reply and counts it once",
  liveEffect(() =>
    Effect.gen(function* () {
      const { owner, rpc, key } = yield* setup;
      const purge = { _tag: "Purge", session: key.session, otherCopies: 0 };
      const count = { _tag: "PurgeCount" };
      const before = yield* rpc(owner, count);
      assert.equal(before.outcome, "Success");
      assert.equal(before.value, 0);
      const first = yield* rpc(owner, purge);
      const retry = yield* rpc(owner, purge);
      assert.equal(first.outcome, "Success");
      assert.deepEqual(retry.value, first.value);

      const after = yield* rpc(owner, count);
      assert.equal(after.value, 1);
    }),
  ),
);

test(
  "readers cannot see how many sessions were purged",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader } = yield* purgedSession;

      assert.equal((yield* Effect.flip(reader.client("PurgeCount", {})))._tag, "Denied");
    }),
  ),
);

test(
  "another owner's purge count stays at zero",
  liveEffect(() =>
    Effect.gen(function* () {
      const { signIn, rpc, count } = yield* purgedSession;

      const secondOwner = yield* signIn("other");
      const unchanged = yield* rpc(secondOwner, count);
      assert.equal(unchanged.value, 0);
    }),
  ),
);

test(
  "a session purged before its first upload is never collected",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, key, position } = yield* purgedSession;

      const start = { ...key, position, target: 1, pieces: [header] };
      assert.equal((yield* history.append(machineId, start))._tag, "Held");
      assert.equal(
        (yield* history.append(machineId, { ...start, session: randomUUID() }))._tag,
        "Position",
      );
    }),
  ),
);

test(
  "a purged session's marker holds no more than one for a session that was never uploaded",
  liveEffect(() =>
    Effect.gen(function* () {
      const { record, owner, reader, rpc, database } = yield* sessionLibrary;
      const time = (minute: number) => `2026-09-01T10:0${minute}:00.000Z`;

      const [session] = yield* record([
        {
          at: time(0),
          events: [
            { kind: "user", at: time(1), body: "Which pump?" },
            { kind: "assistant", at: time(5), body: "The blue one." },
          ],
        },
      ]);

      const { sessions } = yield* reader.client("Sessions", {});
      assert.match(sessions, [{ session, worked: 240_000 }]);

      yield* SqlClient.SqlClient.use(
        (sql) => sql`update history_sessions set saved_title='Fix the pump'`,
      ).pipe(Effect.provide(database));

      for (const purged of [session, randomUUID()]) {
        const purge = { _tag: "Purge", session: purged, otherCopies: 0 };
        assert.equal((yield* rpc(owner, purge)).outcome, "Success");
      }

      const markers = yield* SqlClient.SqlClient.use(
        (sql) => sql`select distinct to_jsonb(h)-array['session','counted_chain'] as marker
          from history_sessions h`,
      ).pipe(Effect.provide(database));

      assert.equal(markers.length, 1, JSON.stringify(markers));
    }),
  ),
);
