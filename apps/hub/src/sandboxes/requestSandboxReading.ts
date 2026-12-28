import { Clock, Effect, Option, Stream, SubscriptionRef } from "effect";

import { unavailable } from "../connections/connectionFailure.ts";

import type { SandboxConnection } from "./sandboxConnections.ts";

export const requestSandboxReading = Effect.fn("Sandbox.requestReading")(function* (
  { store, readings }: SandboxConnection,
  connection: { readonly key: string },
) {
  const now = yield* Clock.currentTimeMillis;

  const changed = SubscriptionRef.changes(store.connection).pipe(
    Stream.filter((current) => current !== connection),
    Stream.runHead,
    Effect.as({
      reading: null,
      failure: unavailable("The sandbox connection changed. Try again."),
    }),
  );

  return yield* SubscriptionRef.changes(readings).pipe(
    Stream.filterEffect((current) => {
      if (!current.belongsTo(connection)) {
        return Effect.succeed(false);
      }

      return current.freshUntil > now
        ? Effect.succeed(true)
        : Effect.as(current.requested.open, false);
    }),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
    Effect.raceFirst(changed),
    Effect.timeoutOrElse({
      duration: "12 seconds",
      orElse: () =>
        Effect.map(SubscriptionRef.get(readings), (current) => ({
          reading: current.belongsTo(connection) ? current.reading : null,
          failure: unavailable("The sandbox provider took too long to answer."),
        })),
    }),
  );
});
