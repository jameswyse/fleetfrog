import { DateTime, Effect, Ref, Schema, Stream } from "effect";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { buildFleet } from "./buildFleet.ts";
import { batchFleetChanges, FleetChange, fleetChanges, fleetsFrom } from "./fleetChange.ts";
import { RepositoryKey } from "./repositoryIdentity.ts";
import { desktop, laptop, testCheckout, testFleet, testMachine } from "./testFleet.ts";

import type { FleetParts } from "./buildFleet.ts";

const remote = (path: string) => ({ _tag: "Remote" as const, host: "example.test", path });
const pump = testCheckout("/work/pump", remote("orchard/pump"));
const roof = testCheckout("/work/roof", remote("orchard/roof"));
const gate = testCheckout("/work/gate", remote("orchard/gate"));

const states = [
  testFleet([testMachine(laptop), [pump, roof]], [testMachine(desktop), [pump]]),
  testFleet([testMachine(laptop, "Bench"), [pump, roof]], [testMachine(desktop), [pump]]),
  testFleet(
    [
      testMachine(laptop, "Bench"),
      [gate, testCheckout("/work/pump", remote("orchard/pump"), "unreadable")],
    ],
    [testMachine(desktop), [pump]],
  ),
  testFleet([testMachine(desktop), [pump]]),
];

const github = (path: string) =>
  testCheckout(`/work/${path}`, { _tag: "Remote", host: "github.com", path });

const reading = (path: string, number: number) => {
  const key = RepositoryKey.make(`remote:github.com/${path}`);

  const pull = {
    number,
    title: "Mend the hinge",
    url: `https://github.com/${path}/pull/${number}`,
    branch: "hinge",
    draft: false,
  };

  return [
    key,
    { key, pullRequests: [pull], onlyOwn: false, readAt: DateTime.makeUnsafe(number) },
  ] as const;
};

const Wire = Schema.fromJsonString(Schema.toCodecJson(FleetChange));
const encode = Schema.encodeEffect(Wire);
const decode = Schema.decodeEffect(Wire);

const send = <E, R>(source: Stream.Stream<FleetParts, E, R>) =>
  source.pipe(
    fleetChanges,
    Stream.mapEffect((change) => encode(change)),
    Stream.mapEffect((message) => decode(message)),
  );

const sent = send(Stream.fromIterable(states));

test(
  "a dashboard that applies each change shows the same fleet as the hub",
  testEffect(() =>
    Effect.gen(function* () {
      const shown = yield* sent.pipe(fleetsFrom, Stream.runCollect);
      assert.deepEqual(
        shown,
        states.map((state) => buildFleet(state)),
      );
    }),
  ),
);

test(
  "large updates arrive in separate frames and appear as one complete fleet",
  testEffect(() =>
    Effect.gen(function* () {
      const copies = Array.from({ length: 501 }, (_, index) =>
        testCheckout(`/work/${index}`, remote("orchard/pump")),
      );

      const initial = testFleet([testMachine(laptop), [roof]], [testMachine(desktop), copies]);

      const frames = yield* Stream.make(initial).pipe(
        fleetChanges,
        batchFleetChanges,
        Stream.chunks,
        Stream.runCollect,
      );

      assert.deepEqual(
        frames.map(
          (frame) =>
            frame.flatMap(({ changedMachines }) =>
              changedMachines.flatMap(({ changedCheckouts }) => changedCheckouts),
            ).length,
        ),
        [500, 2],
      );

      const shown = yield* Stream.fromArrays(...frames).pipe(
        Stream.mapEffect((change) => encode(change)),
        Stream.mapEffect((message) => decode(message)),
        fleetsFrom,
        Stream.runCollect,
      );

      assert.equal(shown.length, 1);
      assert.deepEqual(
        shown[0]?.repositories.map(({ name, checkouts }) => [name, checkouts.length]),
        [
          ["pump", 501],
          ["roof", 1],
        ],
      );
    }),
  ),
);

test(
  "a dashboard that reconnects forgets the machine removed while it was away",
  testEffect(() =>
    Effect.gen(function* () {
      const hub = yield* Ref.make(
        testFleet([testMachine(laptop), [roof]], [testMachine(desktop), [pump]]),
      );

      const shown = send(Stream.fromEffect(Ref.get(hub))).pipe(fleetsFrom, Stream.runHead);

      yield* shown;
      yield* Ref.set(hub, testFleet([testMachine(desktop), [pump]]));

      const { machines, repositories } = yield* Effect.flatMap(shown, Effect.fromOption);
      assert.deepEqual(
        machines.map(({ id }) => id),
        [desktop],
      );
      assert.deepEqual(
        repositories.map(({ name }) => name),
        ["pump"],
      );
    }),
  ),
);

test(
  "a change to a machine's own details keeps the grouped repositories as they were",
  testEffect(() =>
    Effect.gen(function* () {
      const [before, renamed] = yield* sent.pipe(fleetsFrom, Stream.take(2), Stream.runCollect);

      assert(before !== undefined && renamed !== undefined);
      assert.equal(renamed.machines[0]?.customName, "Bench");
      assert.equal(renamed.repositories, before.repositories);
    }),
  ),
);

test(
  "each change carries only the machines and working copies that differ",
  testEffect(() =>
    Effect.gen(function* () {
      const changes = yield* sent.pipe(
        Stream.map(({ changedMachines, removedMachines }) => ({
          machines: changedMachines.map(({ machine, changedCheckouts, removedPaths }) => ({
            id: machine.id,
            changed: changedCheckouts.map(({ path }) => path),
            removed: removedPaths,
          })),
          removedMachines,
        })),
        Stream.runCollect,
      );

      assert.deepEqual(changes, [
        {
          machines: [
            { id: laptop, changed: ["/work/pump", "/work/roof"], removed: [] },
            { id: desktop, changed: ["/work/pump"], removed: [] },
          ],
          removedMachines: [],
        },
        { machines: [{ id: laptop, changed: [], removed: [] }], removedMachines: [] },
        {
          machines: [
            { id: laptop, changed: ["/work/gate", "/work/pump"], removed: ["/work/roof"] },
          ],
          removedMachines: [],
        },
        { machines: [], removedMachines: [laptop] },
      ]);
    }),
  ),
);

test(
  "a dashboard is sent only the pull requests that changed, and forgets those the hub forgot",
  testEffect(() =>
    Effect.gen(function* () {
      const gate1 = reading("orchard/gate", 1);
      const pump2 = reading("orchard/pump", 2);
      const pump3 = reading("orchard/pump", 3);

      const read = [[gate1, pump2], [gate1, pump3], [pump3], []].map((readings) => ({
        ...testFleet([testMachine(laptop), [github("orchard/gate"), github("orchard/pump")]]),
        pullRequests: new Map(readings),
      }));

      const changes = send(Stream.fromIterable(read));
      const shown = yield* changes.pipe(fleetsFrom, Stream.runCollect);

      assert.deepEqual(
        shown.map(({ repositories }) =>
          repositories.flatMap(({ github: latest }) =>
            (latest?.pullRequests ?? []).map(({ number }) => number),
          ),
        ),
        [[1, 2], [1, 3], [3], []],
      );

      const sizes = yield* changes.pipe(
        Stream.map(({ changedPullRequests }) => changedPullRequests.length),
        Stream.runCollect,
      );

      assert.deepEqual(sizes, [2, 1, 0, 0]);
    }),
  ),
);

test(
  "fleet snapshots leave branchless agent pulls in the dedicated pull request view",
  testEffect(() =>
    Effect.gen(function* () {
      const [, { pullRequests }] = reading("orchard/pump", 9);
      const [pull] = pullRequests;
      assert(pull);

      const checkout = {
        ...github("orchard/pump"),
        github: {
          defaultBranch: "main",
          remoteSha: "a",
          trackingSha: null,
          pullRequests,
          unmatchedPullRequests: [{ ...pull, number: 10 }],
          mergedPullRequests: [],
          checkedAt: DateTime.makeUnsafe(0),
        },
      };

      const messages = yield* Stream.make(testFleet([testMachine(laptop), [checkout]])).pipe(
        fleetChanges,
        Stream.mapEffect((change) => encode(change)),
        Stream.runCollect,
      );

      assert.contains(messages.join(""), '"pullRequests":[{"number":9');
      assert.notContains(messages.join(""), "unmatchedPullRequests");
    }),
  ),
);
