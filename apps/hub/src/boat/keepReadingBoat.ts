import { Duration, Effect, Result, SubscriptionRef } from "effect";

import { followConnection } from "../connections/followConnection.ts";
import { BoatReadings, nothingRead } from "./boatReadings.ts";
import { BoatStore } from "./boatStore.ts";
import { readSandboxes } from "./readSandboxes.ts";

const readInterval = Duration.seconds(10);

export const keepReadingBoat = Effect.gen(function* () {
  const { connection } = yield* BoatStore;
  const readings = yield* BoatReadings;

  return yield* followConnection({
    connection,
    readings,
    readingsFrom: () => nothingRead,
    read: Effect.fnUntraced(function* ({ key }) {
      const { reading } = yield* SubscriptionRef.get(readings);
      const outcome = yield* Effect.result(readSandboxes(key, reading));

      yield* SubscriptionRef.set(
        readings,
        Result.isSuccess(outcome)
          ? { reading: outcome.success, failure: null }
          : { reading, failure: outcome.failure },
      );
    }),
    interval: Effect.succeed(readInterval),
    freshFor: Effect.succeed(readInterval),
    task: "Reading sandboxes from Boat",
  });
});
