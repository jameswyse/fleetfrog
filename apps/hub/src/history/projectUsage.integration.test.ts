import { randomUUID } from "node:crypto";

import { Deferred, Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { SessionId } from "@fleetfrog/protocol/domain/history";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { overlapWrites } from "../persistence/testDatabase.ts";
import {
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

test(
  "a usage read during import cannot replace later totals or double count a repeated request",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, reader, key, position, project, database } = yield* setup;

      const charge = line({
        ...common,
        kind: "usage",
        last: counts,
        total: counts,
        request: "first",
        model: "swift",
      });

      const second = line({
        ...common,
        kind: "usage",
        last: { input: 12, output: 3, cached: 0, reasoning: 1 },
        total: null,
        request: "second",
        model: "heron",
      });

      const total = { input: 52, output: 23, cached: 12, reasoning: 5 };
      const totals = reader.client("Usage", { project });
      const start = { ...key, position, target: 130 };

      const first = yield* history.append(machineId, {
        ...start,
        pieces: [header, charge, ...Array.from({ length: 62 }, () => correction)],
      });

      assert(first._tag === "Position");
      const replied = yield* Deferred.make<void>();

      const [, busy] = yield* SqlClient.SqlClient.use((sql) =>
        overlapWrites(
          sql`select 1 from history_sessions where session=${key.session} for update`,
          totals.pipe(Effect.tap(() => Deferred.succeed(replied, undefined))),
          Effect.gen(function* () {
            assert(yield* Deferred.isDone(replied));
          }),
        ),
      ).pipe(Effect.provide(database));

      assert.match(busy, [
        { ...counts, incomplete: 1, byModel: [{ model: "swift", input: 40, output: 20 }] },
      ]);
      assert.match(yield* totals, [{ ...counts, incomplete: 1 }]);

      const next = yield* history.append(machineId, {
        ...start,
        position: first.position,
        pieces: Array.from({ length: 64 }, () => correction),
      });

      assert(next._tag === "Position");
      const last = { ...start, position: next.position, pieces: [charge, second] };

      const [, during] = yield* SqlClient.SqlClient.use((sql) =>
        overlapWrites(
          sql`lock table history_sessions in share mode`,
          totals,
          history.append(machineId, last),
        ),
      ).pipe(Effect.provide(database));

      assert.match(during, [{ ...counts, incomplete: 1 }]);
      assert.match(yield* totals, [{ ...total, incomplete: 0, unresolved: 0 }]);
      assert.equal((yield* history.append(machineId, last))._tag, "Position");
      const replay = yield* totals;
      assert.match(replay, [{ ...total, incomplete: 0, unresolved: 0 }]);
      const byModel = replay[0]?.byModel;
      assert(byModel);
      assert.equal(byModel.length, 2);
      assert.match(
        byModel.find((row) => row.model === "swift"),
        { input: 40, output: 20 },
      );
      assert.match(
        byModel.find((row) => row.model === "heron"),
        { input: 12, output: 3 },
      );
    }),
  ),
);

const mixedUsage = Effect.gen(function* () {
  const hub = yield* setup;
  const { history, machineId, key, position } = hub;

  const summary = { _tag: "Usage" };
  const missing = { ...key, session: SessionId.make(randomUUID()) };

  const uncertain = line({
    ...common,
    kind: "usage",
    last: counts,
    total: null,
    request: null,
  });

  for (const [session, pieces] of [
    [key.session, [header, call, call, usage, usage]],
    [missing.session, [header, uncertain]],
  ] as const) {
    assert.equal(
      (yield* history.append(machineId, {
        ...key,
        session,
        position,
        pieces,
        target: 5,
      }))._tag,
      "Position",
    );
  }

  return { ...hub, summary };
});

test(
  "project usage counts each session once and distinguishes missing and uncertain observations",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, owner, rpc, summary, project } = yield* mixedUsage;

      const response = yield* rpc(owner, summary);
      assert.equal(response.outcome, "Success");

      const expected = [
        {
          project,
          ...counts,
          sessions: 2,
          incomplete: 1,
          unknown: 1,
          unknownCached: 1,
          unknownReasoning: 1,
          unresolved: 1,
          byModel: [{ model: "swift", input: 40, output: 20 }],
        },
      ];

      assert.deepEqual(response.value, expected);
      assert.deepEqual(yield* reader.client("Usage", {}), expected);
    }),
  ),
);

test(
  "project usage excludes other owners and clients without permission",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, editor, owner, rpc, signIn, permit, summary } = yield* mixedUsage;

      assert.equal((yield* Effect.flip(editor.client("Usage", {})))._tag, "Denied");
      const other = yield* signIn("other");
      const hidden = yield* rpc(other, summary);
      assert.deepEqual(hidden.value, []);
      yield* rpc(owner, { ...permit, read: false });
      assert.equal((yield* Effect.flip(reader.client("Usage", {})))._tag, "Denied");
    }),
  ),
);

test(
  "purging a recording removes its tokens from the project summary",
  liveEffect(() =>
    Effect.gen(function* () {
      const { rpc, owner, key, summary, project } = yield* mixedUsage;

      yield* rpc(owner, { _tag: "Purge", session: key.session });
      const after = yield* rpc(owner, summary);
      assert.match(after.value, [
        {
          project,
          sessions: 1,
          unknown: 1,
          unknownCached: 1,
          unknownReasoning: 1,
          byModel: [],
          input: null,
          cached: null,
          output: null,
          reasoning: null,
        },
      ]);
    }),
  ),
);

test(
  "project totals keep each known token breakdown when other sessions omit it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, reader, key, position } = yield* setup;

      for (const [id, model, total] of [
        [1, "swift", { ...counts, reasoning: null }],
        [2, null, { ...counts, cached: null }],
        [3, "heron", { ...counts, cached: 0, reasoning: null }],
      ] as const) {
        const observation = line({
          ...common,
          kind: "usage",
          model,
          last: model ? total : null,
          total,
          request: null,
        });

        const session = SessionId.make(`00000000-0000-4000-8000-00000000000${id}`);
        const batch = { ...key, session, position, target: 2, pieces: [header, observation] };
        assert.equal((yield* history.append(machineId, batch))._tag, "Position");
      }

      assert.match(yield* reader.client("Usage", {}), [
        {
          sessions: 3,
          input: 120,
          output: 60,
          cached: 12,
          reasoning: 4,
          unknown: 0,
          unknownCached: 1,
          unknownReasoning: 2,
          byModel: [
            { model: "heron", input: 40, output: 20 },
            { model: "swift", input: 40, output: 20 },
            { model: null, input: 40, output: 20 },
          ],
        },
      ]);
    }),
  ),
);

test(
  "an unrepresentable token sum leaves other metrics and projects readable",
  liveEffect(() =>
    Effect.gen(function* () {
      const {
        history,
        machineId,
        reader,
        editor,
        key,
        position,
        project,
        rpc,
        owner,
        scan,
        create,
        approve,
      } = yield* setup;

      const high = { ...counts, input: Number.MAX_SAFE_INTEGER, cached: Number.MAX_SAFE_INTEGER };

      const large = line({
        ...common,
        kind: "usage",
        model: "swift",
        last: high,
        total: high,
        request: null,
      });

      for (const observation of [large, large, usage]) {
        const session = SessionId.make(randomUUID());
        assert.equal(
          (yield* history.append(machineId, {
            ...key,
            session,
            position,
            target: 2,
            pieces: [header, observation],
          }))._tag,
          "Position",
        );
      }

      yield* scan("console");
      const second = randomUUID();
      yield* create(second, editor.client, "remote:example.test/console");

      const response = yield* rpc(owner, {
        ...approve,
        project: second,
        repository: "remote:example.test/console",
      });

      assert.equal(response.outcome, "Success");

      const { source } = yield* decodeApproval(response.value);

      assert.equal(
        (yield* history.append(machineId, {
          ...key,
          source,
          position,
          target: 2,
          pieces: [header, usage],
        }))._tag,
        "Position",
      );

      const filtered = yield* rpc(owner, { _tag: "Usage", project: second });
      assert.equal(filtered.outcome, "Success");

      const expected = {
        project: second,
        sessions: 1,
        ...counts,
        byModel: [{ model: "swift", input: 40, output: 20 }],
      };

      assert.match(filtered.value, [expected]);

      const summary = yield* reader.client("Usage", {});
      assert.equal(summary.length, 2);
      assert.match(
        summary.find((row) => row.project === project),
        {
          sessions: 3,
          input: null,
          cached: null,
          output: 60,
          reasoning: 12,
          byModel: [{ model: "swift", input: null, output: 60 }],
        },
      );
      assert.match(
        summary.find((row) => row.project === second),
        expected,
      );
    }),
  ),
);
