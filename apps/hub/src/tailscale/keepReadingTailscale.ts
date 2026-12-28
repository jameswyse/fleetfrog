import { DateTime, Duration, Effect, Result, SubscriptionRef } from "effect";

import { followConnection } from "../connections/followConnection.ts";
import { deviceReader } from "./tailscaleApi.ts";
import { readingsFrom, TailscaleReadings } from "./tailscaleReadings.ts";
import { TailscaleStore, type TailscaleSettings } from "./tailscaleStore.ts";

const readInterval = Effect.succeed(Duration.minutes(1));

export const keepReadingTailscale = Effect.gen(function* () {
  const { connection } = yield* TailscaleStore;
  const readings = yield* TailscaleReadings;
  const readDevices = yield* deviceReader;

  return yield* followConnection({
    connection,
    readings,
    readingsFrom,
    read: Effect.fn("Tailscale.read")(function* ({ clientSecret }: TailscaleSettings) {
      const outcome = yield* Effect.result(readDevices(clientSecret));
      const readAt = yield* DateTime.now;

      yield* SubscriptionRef.update(readings, ({ reading }) =>
        Result.match(outcome, {
          onSuccess: (devices) => ({
            reading: {
              clientSecret,
              devices: new Map(devices.map((device) => [device.nodeId, device])),
              readAt,
            },
            failure: null,
          }),
          onFailure: (failure) => ({ reading, failure }),
        }),
      );
    }),
    interval: readInterval,
    freshFor: readInterval,
    unwatched: true,
    task: "Reading devices from Tailscale",
  });
});
