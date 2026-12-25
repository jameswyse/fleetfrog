import { Effect, Layer } from "effect";

export const registerServiceWorker = Layer.effectDiscard(
  Effect.promise(() => navigator.serviceWorker.register("/service-worker.js")).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Unable to register the page shown when the hub can't be reached", cause),
    ),
    Effect.when(Effect.sync(() => "serviceWorker" in navigator)),
    Effect.forkScoped,
  ),
);
