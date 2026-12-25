import { Duration, Effect, Option, Predicate, Schema, Stream } from "effect";
import { Query } from "effect/ui";

import { Hub, watchResult } from "#/rpc/Hub.ts";
import { BoatStatus } from "@fleetfrog/protocol/domain/boat";

export class LiveBoat extends Query.StreamService<LiveBoat>()("web/LiveBoat", {
  args: {},
  success: watchResult(Schema.NullOr(BoatStatus)),
}) {
  static readonly layer = this.toLayer(
    Effect.map(Hub, (hub) => () => hub.watch((client) => client.WatchBoat())),
  );
}

const longestWait = Duration.seconds(3);

const awaitsFirstReading = (watched: typeof LiveBoat.success.Type) =>
  watched._tag === "Ready" &&
  watched.value !== null &&
  watched.value.reading === null &&
  watched.value.failure === null;

export class AnsweredBoat extends Query.StreamService<AnsweredBoat>()("web/AnsweredBoat", {
  args: {},
  success: LiveBoat.success,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) => () =>
        hub
          .watch((client) => client.WatchBoat())
          .pipe(
            Stream.zipWithPrevious,
            Stream.switchMap(([previous, watched]) => {
              if (!awaitsFirstReading(watched)) {
                return Stream.succeed(watched);
              }

              return Option.exists(previous, Predicate.not(awaitsFirstReading))
                ? Stream.empty
                : Stream.fromEffect(Effect.delay(Effect.succeed(watched), longestWait));
            }),
          ),
    ),
  );
}
