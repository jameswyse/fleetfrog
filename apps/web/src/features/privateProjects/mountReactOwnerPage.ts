import { Effect, Fiber, Layer, ManagedRuntime } from "effect";

import { OwnerClient } from "#/rpc/OwnerClient.ts";

const runtime = ManagedRuntime.make(OwnerClient.layer);

export function mountReactOwnerPage(page: Layer.Layer<never, never, OwnerClient>) {
  const app = runtime.runFork(page.pipe(Layer.launch, Effect.withTracerEnabled(false)));

  return () => {
    Effect.runFork(Fiber.interrupt(app));
  };
}
