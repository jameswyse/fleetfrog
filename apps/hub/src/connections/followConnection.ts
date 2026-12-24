import { Array, Duration, Effect, Stream, SubscriptionRef } from "effect";

import { DashboardPresence } from "../dashboard/dashboardPresence.ts";
import { outliveFailures } from "../persistence/repeatInBackground.ts";

import type { StorageError } from "../persistence/storageFailure.ts";
import type { ConnectionFailure } from "./connectionFailure.ts";

const shortestInterval = Duration.minutes(1);

export const followConnection = Effect.fnUntraced(function* <
  Connection,
  Readings extends { readonly failure: ConnectionFailure | null },
  R,
>({
  connection: connections,
  readings,
  nothingRead,
  read,
  interval,
  task,
}: {
  readonly connection: SubscriptionRef.SubscriptionRef<Connection | null>;
  readonly readings: SubscriptionRef.SubscriptionRef<Readings>;
  readonly nothingRead: Readings;
  readonly read: (connection: Connection) => Effect.Effect<void, StorageError, R>;
  readonly interval: Effect.Effect<Duration.Duration>;
  readonly task: string;
}) {
  const presence = yield* DashboardPresence;

  const dashboardOpen = SubscriptionRef.changes(presence.watchers).pipe(
    Stream.filter((watchers) => watchers > 0),
    Stream.runHead,
  );

  const follow = (connection: Connection) =>
    Effect.gen(function* () {
      yield* dashboardOpen;
      yield* outliveFailures(read(connection), task);
      const { failure } = yield* SubscriptionRef.get(readings);

      yield* Effect.sleep(
        Array.reduce(
          [yield* interval, failure?.wait ?? Duration.zero],
          shortestInterval,
          Duration.max,
        ),
      );
    }).pipe(Effect.forever);

  const untilReconnected = Effect.gen(function* () {
    const connection = yield* SubscriptionRef.get(connections);
    yield* SubscriptionRef.set(readings, nothingRead);

    yield* Effect.raceFirst(
      connection === null ? Effect.never : follow(connection),
      SubscriptionRef.changes(connections).pipe(
        Stream.filter((latest) => latest !== connection),
        Stream.runHead,
      ),
    );
  });

  return yield* Effect.forever(untilReconnected);
});
