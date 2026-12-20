import { Context, Effect, Layer } from "effect";

import { HubConfig } from "../hubConfig.ts";

import type { ProjectStore } from "./store.ts";

export class ActiveProjects extends Context.Service<
  ActiveProjects,
  ProjectStore["Service"] | null
>()("fleetfrog/ActiveProjects") {
  static readonly layer = Layer.effect(
    ActiveProjects,
    Effect.gen(function* () {
      const { projects } = yield* HubConfig;

      if (projects === null) {
        return null;
      }

      const { configuredStore, ProjectStore } = yield* Effect.promise(() => import("./store.ts"));

      return Context.get(yield* Layer.build(configuredStore), ProjectStore);
    }),
  );
}
