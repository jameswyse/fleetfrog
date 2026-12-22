import { Effect, Ref, Schema, Stream } from "effect";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { buildFleet } from "./buildFleet.ts";
import { FleetChange, fleetChanges, fleetsFrom } from "./fleetChange.ts";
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
