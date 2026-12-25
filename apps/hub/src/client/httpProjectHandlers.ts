import { Effect, Layer, Stream } from "effect";

import { CurrentCaller, ProjectRpcs } from "@fleetfrog/protocol/dashboard/clientRpcs";

import { ProjectHandlers } from "./projectHandlers.ts";

const EarlierDashboardWatch = ProjectRpcs.toLayerHandler(
  "WatchProjects",
  Effect.gen(function* () {
    const watch = yield* ProjectRpcs.accessHandler("WatchProjects");

    return (payload, options) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const { _tag: caller } = yield* CurrentCaller;
          const result = watch(payload, options);

          const updates = Effect.isEffect(result)
            ? Stream.unwrap(Effect.map(result, Stream.fromQueue))
            : result;

          return caller === "Owner" ? Stream.take(updates, 1) : updates;
        }),
      );
  }),
);

export const HttpProjectHandlers = EarlierDashboardWatch.pipe(Layer.provideMerge(ProjectHandlers));
