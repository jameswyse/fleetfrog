import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { overlapWrites } from "../persistence/testDatabase.ts";
import { setup, common, line, header, call, correction, counts, usage } from "./testHistory.ts";

test(
  "a request with an older version cannot resume or append",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, key, position } = yield* setup;

      const older = { ...key, version: 3 };
      assert.equal((yield* history.position(machineId, older))._tag, "Denied");
      assert.equal(
        (yield* history.append(machineId, {
          ...older,
          position,
          target: 2,
          pieces: [header, call],
        }))._tag,
        "Denied",
      );
    }),
  ),
);

test(
  "an invalid batch rolls back so the corrected batch can be retried",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, key, position } = yield* setup;

      const start = { ...key, position, target: 2, pieces: [header, call] };
      assert.equal(
        (yield* history.append(machineId, { ...start, pieces: [header, "invalid\n"] }))._tag,
        "Held",
      );
      assert.deepEqual(yield* history.position(machineId, key), { _tag: "Position", position });
      assert.equal((yield* history.append(machineId, start))._tag, "Position");
    }),
  ),
);

test(
  "revoking a grant while a search waits denies the search",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, database } = yield* setup;

      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;

        const search = { text: "revision" };

        const [, error] = yield* overlapWrites(
          sql`delete from project_grants where id=${reader.id}`,
          Effect.flip(reader.client("Search", search)),
        );

        assert.equal(error._tag, "Denied");
      }).pipe(Effect.provide(database));
    }),
  ),
);

test(
  "a shorter archive cannot hide an interrupted import's missing records",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, reader, key, position } = yield* setup;
      const start = { ...key, position, target: 4, pieces: [header, call] };
      const first = yield* history.append(machineId, start);
      assert(first._tag === "Position");

      const resumed = yield* history.append(machineId, {
        ...start,
        position: first.position,
        pieces: [correction],
        target: 3,
      });

      assert(resumed._tag === "Position");
      const read = { session: key.session };
      const totals = reader.client("Usage", {});
      assert.match(yield* totals, [{ unknown: 1, input: null, incomplete: 1 }]);
      assert.equal((yield* reader.client("Session", read)).session.incomplete, true);
      assert.match((yield* reader.client("Search", { text: "revision two" })).hits, [
        { incomplete: true },
      ]);
      assert.equal(
        (yield* history.append(machineId, {
          ...start,
          position: resumed.position,
          pieces: [usage],
        }))._tag,
        "Position",
      );
      assert.equal((yield* reader.client("Session", read)).session.incomplete, false);
      assert.match(yield* totals, [{ ...counts, unknown: 0, incomplete: 0 }]);
    }),
  ),
);

test(
  "an escaped NUL or broken surrogate in metadata leaves the session readable at the previous position",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, key, position, reader } = yield* setup;
      const start = { ...key, position, target: 3, pieces: [header, call] };
      const first = yield* history.append(machineId, start);
      assert(first._tag === "Position");

      for (const invalid of [{ model: "bad\0model" }, { at: "\ud800" }]) {
        const piece = line({ ...common, ...invalid, kind: "assistant", body: "unreadable" });
        assert.equal(
          (yield* history.append(machineId, {
            ...start,
            position: first.position,
            pieces: [piece],
          }))._tag,
          "Held",
        );
      }

      assert.deepEqual(yield* history.position(machineId, key), first);
      assert.equal((yield* reader.client("Session", { session: key.session })).events.length, 2);
    }),
  ),
);
