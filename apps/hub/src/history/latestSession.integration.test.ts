import { Effect } from "effect";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { setup, header, call, correction } from "./testHistory.ts";

const longerCopy = Effect.gen(function* () {
  const hub = yield* setup;
  const { history, machineId, key, position, reader } = hub;

  const start = {
    ...key,
    position,
    target: 64,
    pieces: [header, ...Array.from({ length: 63 }, () => call)],
  };

  const first = yield* history.append(machineId, start);
  assert(first._tag === "Position");
  const totals = reader.client("Usage", {});

  return { ...hub, start, first, totals };
});

test(
  "an identical first batch from a longer copy leaves a gap until it finishes",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, key, reader, start, first, totals } = yield* longerCopy;

      assert.match(yield* totals, [{ incomplete: 0, input: null }]);
      assert.deepEqual(yield* history.append(machineId, { ...start, target: 65 }), first);
      assert.match(yield* totals, [{ incomplete: 1, input: null }]);
      const read = { session: key.session };
      assert.equal((yield* reader.client("Session", read)).session.incomplete, true);

      assert.equal(
        (yield* history.append(machineId, {
          ...start,
          position: first.position,
          target: 65,
          pieces: [correction],
        }))._tag,
        "Position",
      );
      assert.equal((yield* reader.client("Session", read)).session.incomplete, false);
      assert.match(yield* totals, [{ incomplete: 0, input: null }]);
    }),
  ),
);

test(
  "the latest window moves by one event when a longer archive finishes",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, key, reader, rpc, owner, start, first } = yield* longerCopy;

      assert.deepEqual(yield* history.append(machineId, { ...start, target: 65 }), first);

      const read = { session: key.session };

      const latest = { ...read, window: "latest" } as const;
      const current = yield* reader.client("Session", latest);
      assert.equal(current.events[0]?.ordinal, 44);
      assert.equal(current.from, null);
      assert.equal((yield* rpc(owner, { _tag: "Session", ...latest, from: 0 })).outcome, "Defect");
      assert.equal(
        (yield* history.append(machineId, {
          ...start,
          position: first.position,
          target: 65,
          pieces: [correction],
        }))._tag,
        "Position",
      );

      const page = yield* reader.client("Session", latest);
      assert.equal(page.events[0]?.ordinal, 45);
      assert.match(page.events.at(-1), {
        ordinal: 64,
        length: 26,
        event: { kind: "assistant", body: "Corrected to revision two." },
      });
      assert.equal(page.from, null);
    }),
  ),
);
