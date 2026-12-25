import { Duration, Effect, Result, SubscriptionRef } from "effect";

import { followConnection } from "../connections/followConnection.ts";
import { readSandboxes } from "./boatApi.ts";
import { BoatReadings, nothingRead } from "./boatReadings.ts";
import { BoatStore } from "./boatStore.ts";

const readInterval = Duration.seconds(10);

export const keepReadingBoat = Effect.gen(function* () {
  const { connection } = yield* BoatStore;
  const readings = yield* BoatReadings;

  return yield* followConnection({
    connection,
    readings,
    readingsFrom: () => nothingRead,
    read: ({ key }) =>
      Effect.result(readSandboxes(key)).pipe(
        Effect.flatMap((outcome) =>
          SubscriptionRef.update(readings, ({ reading }) =>
            Result.isSuccess(outcome)
              ? { reading: outcome.success, failure: null }
              : { reading, failure: outcome.failure },
          ),
        ),
      ),
    interval: Effect.succeed(readInterval),
    freshFor: Effect.succeed(readInterval),
    task: "Reading sandboxes from Boat",
  });
});
