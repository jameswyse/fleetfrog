import { Effect } from "effect";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { approveClaude, setup, common, line, header, counts, usage } from "./testHistory.ts";

const completedResponse = Effect.gen(function* () {
  const hub = yield* setup;
  const { history, machineId, position, reader, project, key } = hub;
  const claude = yield* approveClaude(hub);

  const block = {
    ...common,
    kind: "usage",
    model: "swift",
    request: "req_1",
    claude: {
      message: "msg_1",
      uncached: 10,
      cached: 6,
      cacheWrite: 2,
      output: 1,
      reasoning: null,
    },
    last: null,
    total: null,
  };

  const advisor = line({
    ...block,
    model: "heron",
    claude: {
      ...block.claude,
      uncached: 3,
      cached: 0,
      cacheWrite: null,
      output: 2,
      reasoning: 0,
      advisor: 0,
    },
  });

  const first = { position, target: 3, pieces: [header, line(block), advisor] };
  const initial = yield* history.append(machineId, { ...claude, ...first });
  assert(initial._tag === "Position");
  const totals = reader.client("Usage", { project });
  assert.match(yield* totals, [{ input: 21, output: 3, cached: 6, unresolved: 0 }]);

  const final = line({
    ...block,
    model: null,
    claude: {
      ...block.claude,
      uncached: null,
      cached: 8,
      cacheWrite: 4,
      output: 5,
      reasoning: 2,
    },
  });

  const next = { ...claude, position: initial.position, target: 5, pieces: [final, advisor] };
  const end = yield* history.append(machineId, next);
  assert(end._tag === "Position");
  assert.deepEqual(yield* history.append(machineId, next), end);

  return { reader, project, totals, block, key, first, history, machineId, claude, end };
});

test(
  "a later Claude block completes a response without repeating its tokens or its advisor's",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, project, totals, block } = yield* completedResponse;

      const expectedUsage = { input: 25, output: 7, cached: 8, reasoning: 2, unresolved: 0 };

      const expected = [
        {
          ...expectedUsage,
          sessions: 1,
          byModel: [
            { model: "heron", input: 3, output: 2 },
            { model: "swift", input: 22, output: 5 },
          ],
        },
      ];

      assert.match(yield* totals, expected);
      assert.match(yield* totals, expected);
      const { sessions } = yield* reader.client("Sessions", { project });
      const [recording] = sessions;
      assert(recording);
      const page = yield* reader.client("Session", { session: recording.session });
      assert.deepEqual(page.usage, expectedUsage);
      assert.match(page.events[1]?.event, { last: block.last, claude: block.claude });
    }),
  ),
);

test(
  "Codex cannot import a Claude usage block",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, key, first } = yield* completedResponse;

      assert.equal((yield* history.append(machineId, { ...key, ...first }))._tag, "Held");
    }),
  ),
);

test(
  "invalid Claude usage blocks leave the recording at its last valid position",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, claude, end, block } = yield* completedResponse;

      for (const invalid of [
        usage,
        line({ ...block, last: counts }),
        line({ ...block, total: counts }),
      ]) {
        assert.equal(
          (yield* history.append(machineId, {
            ...claude,
            position: end.position,
            target: 6,
            pieces: [invalid],
          }))._tag,
          "Held",
        );
      }

      assert.deepEqual(yield* history.position(machineId, claude), end);
    }),
  ),
);
