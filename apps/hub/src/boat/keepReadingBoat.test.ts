import { DateTime, Effect, Layer, Stream, SubscriptionRef } from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { DashboardPresence } from "../dashboard/dashboardPresence.ts";
import { BoatReadings, type Readings } from "./boatReadings.ts";
import { BoatStore, type BoatConnection } from "./boatStore.ts";
import { keepReadingBoat } from "./keepReadingBoat.ts";
import { testBoat } from "./testBoat.ts";

const key = "boat_seed";

const setUp = Effect.fnUntraced(function* () {
  const boat = testBoat(key, [
    { name: "greenhouse", awakeSince: "2026-12-05T08:00:00Z", dollars: 1.5 },
    { name: "wilted", state: "error" },
    { name: "compost", state: "archived", dollars: 9 },
    { name: "seedling", awakeSince: "2026-12-02T08:00:00Z", dollars: 4 },
  ]);

  const connection = yield* SubscriptionRef.make<BoatConnection | null>({ key });

  const context = yield* Layer.build(
    Layer.mergeAll(
      BoatReadings.layer,
      DashboardPresence.layer,
      Layer.mock(BoatStore, { connection }),
    ),
  );

  return yield* Effect.gen(function* () {
    const readings = yield* BoatReadings;
    const presence = yield* DashboardPresence;

    yield* keepReadingBoat.pipe(
      Effect.provideService(FetchHttpClient.Fetch, boat.fetch),
      Effect.forkScoped,
    );

    const until = (matches: (current: Readings) => boolean) =>
      SubscriptionRef.changes(readings).pipe(
        Stream.filter(matches),
        Stream.runHead,
        Effect.andThen(SubscriptionRef.get(readings)),
      );

    return {
      ...boat,
      connection,
      until,
      open: Effect.forkScoped(Stream.runDrain(presence.watch)),
    };
  }).pipe(Effect.provideContext(context));
});

const names = (awake: ReadonlyArray<{ readonly name: string }> | undefined) =>
  awake?.map(({ name }) => name);

test(
  "Boat hears nothing until a dashboard opens, then only awake sandboxes are kept, longest first",
  testEffect(() =>
    Effect.gen(function* () {
      const { open, pagesOf, requests, until } = yield* setUp();
      pagesOf(1);
      yield* TestClock.adjust("1 day");
      assert.equal(requests.length, 0);

      yield* open;
      const { reading } = yield* until((current) => current.reading !== null);

      assert.deepEqual(
        reading?.awake.map(({ name, dollarsThisMonth }) => [name, dollarsThisMonth]),
        [
          ["seedling", 4],
          ["greenhouse", 1.5],
        ],
      );
      assert.equal(reading?.dollarsThisMonth, 25.2);
      assert.equal(reading && DateTime.formatIso(reading.monthStart), "2026-12-01T00:00:00.000Z");
      assert(
        requests.every(
          ({ url, redirect }) => url.origin === "https://boat.dev" && redirect === "manual",
        ),
      );
    }),
  ),
);

test(
  "a sandbox that starts while a dashboard is open shows within ten seconds",
  testEffect(() =>
    Effect.gen(function* () {
      const { open, sandboxes, until } = yield* setUp();
      yield* open;
      yield* until(({ reading }) => reading !== null);

      sandboxes.push({ name: "sprout", awakeSince: "2026-12-06T08:00:00Z", dollars: 0 });
      yield* TestClock.adjust("10 seconds");
      const { reading } = yield* until((current) => current.reading?.awake.length === 3);
      assert.deepEqual(names(reading?.awake), ["seedling", "greenhouse", "sprout"]);
    }),
  ),
);

test(
  "Boat gets a minute to recover from a failure",
  testEffect(() =>
    Effect.gen(function* () {
      const { answerAgain, open, refuseWith, requests, until } = yield* setUp();
      refuseWith(503, "service_unavailable", "/api/v1/sandboxes/costs");
      yield* open;
      yield* until(({ failure }) => failure !== null);
      answerAgain();
      const asked = requests.length;

      yield* TestClock.adjust("59 seconds");
      assert.equal(requests.length, asked);

      yield* TestClock.adjust("1 second");
      yield* until(({ failure }) => failure === null);
    }),
  ),
);

test(
  "a failure keeps the last answer and its age until Boat answers again",
  testEffect(() =>
    Effect.gen(function* () {
      const { answerAgain, open, refuseWith, sandboxes, until } = yield* setUp();
      yield* open;
      const first = yield* until(({ reading }) => reading !== null);

      sandboxes.length = 0;
      refuseWith(503, "service_unavailable", "/api/v1/sandboxes/costs");
      yield* TestClock.adjust("10 seconds");
      const failed = yield* until(({ failure }) => failure !== null);

      assert.deepEqual(names(failed.reading?.awake), ["seedling", "greenhouse"]);
      assert.deepEqual(failed.reading?.readAt, first.reading?.readAt);

      answerAgain();
      yield* TestClock.adjust("1 minute");
      const recovered = yield* until(({ failure }) => failure === null);
      assert.deepEqual(recovered.reading?.awake, []);
    }),
  ),
);

test(
  "disconnecting forgets what Boat answered",
  testEffect(() =>
    Effect.gen(function* () {
      const { connection, open, until } = yield* setUp();
      yield* open;
      yield* until(({ reading }) => reading !== null);

      yield* SubscriptionRef.set(connection, null);
      const { reading, failure } = yield* until((current) => current.reading === null);
      assert.deepEqual({ reading, failure }, { reading: null, failure: null });
    }),
  ),
);
