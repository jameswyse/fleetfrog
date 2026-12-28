import { Clock, Duration, Effect, Result, SubscriptionRef } from "effect";

import {
  SandboxProvider,
  sandboxProviderNames,
  type SandboxReading,
} from "@fleetfrog/protocol/domain/sandbox";

import { followConnection, retryDelay } from "../connections/followConnection.ts";
import { readBoat } from "./boat/readBoat.ts";
import { exeDevReader } from "./exeDev/readExeDev.ts";
import { readFly } from "./fly/readFly.ts";
import { snapshot, SandboxConnections, type SandboxReadings } from "./sandboxConnections.ts";

import type { ConnectionFailure } from "../connections/connectionFailure.ts";

const readInterval = Duration.seconds(10);

type Read = (
  key: string,
  earlier: SandboxReading | null,
) => Effect.Effect<SandboxReadings, ConnectionFailure>;

const answered = (reading: SandboxReading): SandboxReadings => ({ reading, failure: null });

const keepReading = Effect.fnUntraced(function* (provider: SandboxProvider, read: Read) {
  const { store, readings } = (yield* SandboxConnections)[provider];

  return yield* followConnection({
    connection: store.connection,
    readings,
    readingsFrom: (connection) => snapshot(connection),
    requested: SubscriptionRef.get(readings).pipe(
      Effect.flatMap(({ requested }) => requested.await),
    ),
    read: Effect.fnUntraced(function* (connection) {
      const { reading } = yield* SubscriptionRef.get(readings);
      const outcome = yield* Effect.result(read(connection.key, reading));

      const answer = Result.isSuccess(outcome)
        ? outcome.success
        : { reading, failure: outcome.failure };

      const delay = answer.failure ? retryDelay(answer.failure) : readInterval;
      const freshUntil = (yield* Clock.currentTimeMillis) + Duration.toMillis(delay);
      yield* SubscriptionRef.set(readings, snapshot(connection, answer, freshUntil));
    }),
    interval: Effect.succeed(readInterval),
    freshFor: Effect.succeed(readInterval),
    unwatched: true,
    task: `Reading sandboxes from ${sandboxProviderNames[provider]}`,
  });
});

export const keepReadingSandboxes = Effect.gen(function* () {
  const readers: Record<SandboxProvider, Read> = {
    boat: (key, earlier) => Effect.map(readBoat(key, earlier), answered),
    exeDev: yield* exeDevReader,
    fly: (token) => Effect.map(readFly(token), answered),
  };

  return yield* Effect.forEach(
    SandboxProvider.literals,
    (provider) => keepReading(provider, readers[provider]),
    { concurrency: "unbounded", discard: true },
  );
});
