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
  "retrying a purge returns the one recoverable receipt",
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
      const receipt = first.value;
      assert.deepEqual(retry.value, receipt);
      const recovered = yield* rpc(owner, { _tag: "Receipts" });
      assert.equal(recovered.outcome, "Success");
      assert.deepEqual(recovered.value, [receipt]);

      const after = yield* rpc(owner, count);
      assert.equal(after.value, 1);
    }),
  ),
);

test(
  "readers cannot see purge receipts or counts",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader } = yield* purgedSession;

      assert.equal((yield* Effect.flip(reader.client("Receipts", {})))._tag, "Denied");
      assert.equal((yield* Effect.flip(reader.client("PurgeCount", {})))._tag, "Denied");
    }),
  ),
);

test(
  "another owner's purge receipts and count remain empty",
  liveEffect(() =>
    Effect.gen(function* () {
      const { signIn, rpc, count } = yield* purgedSession;

      const secondOwner = yield* signIn("other");
      const other = yield* rpc(secondOwner, { _tag: "Receipts" });
      assert.deepEqual(other.value, []);
      const unchanged = yield* rpc(secondOwner, count);
      assert.equal(unchanged.value, 0);
    }),
  ),
);

test(
  "a purge receipt for a session absent from the backup blocks its first upload",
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
