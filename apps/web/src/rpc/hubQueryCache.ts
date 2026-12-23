import { Effect, Layer, Stream } from "effect";
import { Query } from "effect/ui";

import { Hub } from "./Hub.ts";

const hubReachable = Layer.effect(
  Query.Connectivity,
  Effect.gen(function* () {
    const { fleet } = yield* Hub;
    const signal = Query.makeSignal();

    yield* fleet.pipe(
      Stream.runForEach(({ status }) =>
        Effect.sync(() => signal.set(status !== "Restarting" && status !== "Reconnecting")),
      ),
      Effect.forkScoped,
    );

    return signal;
  }),
);

export const hubQueryCache = Query.layer().pipe(Layer.provide(hubReachable));
