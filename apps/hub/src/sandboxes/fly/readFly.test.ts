import { Effect } from "effect";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { testSandboxReadings } from "../testSandboxReadings.ts";
import { testFly } from "./testFly.ts";

const read = Effect.fnUntraced(function* (sprites: Parameters<typeof testFly>[1]) {
  const service = testFly("fm2_seed", sprites);
  const { fly, open } = yield* testSandboxReadings({ fly: service });

  yield* open;
  const { reading } = yield* fly.until((current) => current.reading !== null);

  return { reading, requests: service.requests };
});

test(
  "a running Sprite shows its size, and nothing Fly.io doesn't report",
  testEffect(() =>
    Effect.gen(function* () {
      const { reading } = yield* read([{ name: "greenhouse" }]);

      assert.deepEqual(reading?.awake, [
        {
          id: "id-greenhouse",
          name: "greenhouse",
          vcpus: 2,
          memoryBytes: 4_294_967_296,
          diskLimitBytes: 107_374_182_400,
          startedWith: null,
          dollarsThisMonth: null,
          awakeSince: null,
          stops: null,
          dollarsPerHour: null,
          usage: null,
          disk: null,
        },
      ]);
      assert.equal(reading?.thisMonth, null);
    }),
  ),
);

test(
  "a Sprite that never sleeps by itself is marked as running until someone stops it",
  testEffect(() =>
    Effect.gen(function* () {
      const { reading } = yield* read([{ name: "pump", alwaysOn: true }, { name: "greenhouse" }]);

      assert.deepEqual(
        reading?.awake.map(({ name, stops }) => [name, stops?._tag ?? null]),
        [
          ["pump", "OnlyWhenAsked"],
          ["greenhouse", null],
        ],
      );
    }),
  ),
);

test(
  "every kind of sleep reads as asleep, and a Sprite that can't simply wake says why",
  testEffect(() =>
    Effect.gen(function* () {
      const { reading } = yield* read([
        { name: "compost", status: "suspended" },
        { name: "trellis", status: "warm" },
        { name: "orchard", status: "cold" },
        { name: "pond", status: "cold", spendLimitReached: true },
        { name: "vine", status: "error" },
        { name: "weed", status: "deleting" },
      ]);

      assert.deepEqual(reading?.awake, []);
      assert.deepEqual(
        reading?.notAwake.map(({ name, state }) => [name, state]),
        [
          ["compost", "asleep"],
          ["trellis", "asleep"],
          ["orchard", "asleep"],
          ["pond", "stopped by its spend limit"],
          ["vine", "error"],
          ["weed", "deleting"],
        ],
      );
    }),
  ),
);

test(
  "a long list is read to its end, and only by listing, which never wakes a Sprite",
  testEffect(() =>
    Effect.gen(function* () {
      const names = Array.from({ length: 501 }, (_, index) => `bed-${index}`);

      const { reading, requests } = yield* read(
        names.map((name) => ({ name, status: "suspended" })),
      );

      assert.deepEqual(
        reading?.notAwake.map(({ name }) => name),
        names,
      );
      assert.deepEqual(requests, ["GET /v1/sprites", "GET /v1/sprites"]);
    }),
  ),
);
