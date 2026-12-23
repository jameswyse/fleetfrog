import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { setup, header } from "./testHistory.ts";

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
