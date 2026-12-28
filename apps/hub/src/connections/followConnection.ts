import { Duration, Effect, Option, Stream, SubscriptionRef } from "effect";

import { DashboardPresence } from "../dashboard/dashboardPresence.ts";
import { outliveFailures } from "../persistence/repeatInBackground.ts";

import type { StorageError } from "../persistence/storageFailure.ts";
import type { ConnectionFailure } from "./connectionFailure.ts";

const unwatchedInterval = Duration.hours(1);
const unwatchedRetry = Duration.minutes(10);

export const retryDelay = (failure: ConnectionFailure) =>
  Duration.max(failure.wait, Duration.minutes(1));

export const followConnection = Effect.fnUntraced(function* <
  Connection,
  Readings extends { readonly failure: ConnectionFailure | null },
  R,
>({
  connection: connections,
  readings,
  readingsFrom,
  read,
  interval,
  freshFor,
  requested = Effect.never,
  unwatched = false,
  isFailing = ({ failure }) => failure !== null,
  task,
}: {
  readonly connection: SubscriptionRef.SubscriptionRef<Connection | null>;
  readonly readings: SubscriptionRef.SubscriptionRef<Readings>;
  readonly readingsFrom: (connection: Connection | null, earlier: Readings) => Readings;
  readonly read: (connection: Connection) => Effect.Effect<void, StorageError, R>;
  readonly interval: Effect.Effect<Duration.Duration>;
  readonly freshFor: Effect.Effect<Duration.Duration>;
  readonly requested?: Effect.Effect<void>;
  readonly unwatched?: boolean;
  readonly isFailing?: (readings: Readings) => boolean;
  readonly task: string;
}) {
  const presence = yield* DashboardPresence;

  const dashboardOpen = SubscriptionRef.changes(presence.watchers).pipe(
    Stream.filter((watchers) => watchers > 0),
    Stream.runHead,
  );

  const anotherDashboardOpened = SubscriptionRef.changes(presence.watchers).pipe(
    Stream.zipWithPrevious,
    Stream.filter(([before, watchers]) => Option.exists(before, (count) => watchers > count)),
    Stream.runHead,
  );

  const dueUnwatched = Effect.gen(function* () {
    const failing = isFailing(yield* SubscriptionRef.get(readings));
    yield* Effect.sleep(failing ? unwatchedRetry : unwatchedInterval);
  });

  const wanted = Effect.raceAllFirst([
    dashboardOpen,
    requested,
    unwatched ? dueUnwatched : Effect.never,
  ]);

  const readThenPause = Effect.fnUntraced(function* (connection: Connection) {
    yield* outliveFailures(read(connection), task);
    const { failure } = yield* SubscriptionRef.get(readings);

    const pause = failure === null ? Duration.zero : retryDelay(failure);

    const longest = Duration.max(yield* interval, pause);
    const shortest = Duration.min(longest, Duration.max(yield* freshFor, pause));

    yield* Effect.sleep(shortest);
    yield* Effect.sleep(Duration.subtract(longest, shortest)).pipe(
      Effect.raceFirst(anotherDashboardOpened),
    );
  });

  const follow = (connection: Connection) =>
    Effect.andThen(
      unwatched ? Effect.void : wanted,
      Effect.forever(Effect.andThen(readThenPause(connection), wanted)),
    );

  const untilReconnected = Effect.gen(function* () {
    const connection = yield* SubscriptionRef.get(connections);
    yield* SubscriptionRef.update(readings, (earlier) => readingsFrom(connection, earlier));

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
