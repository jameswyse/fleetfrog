import * as Docker from "@alchemy.run/docker";
import * as Cluster from "@alchemy.run/effect-cluster";
import { NodeServices } from "@effect/platform-node";
import { AlchemyContextLive } from "alchemy/AlchemyContext";
import { stackFromEnv } from "alchemy/Runtime/Bootstrap";
import { createHostRuntimeContext } from "alchemy/Runtime/Process";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { Config, Effect, Layer } from "effect";

import projectRunner from "./projectRunner.ts";

export const clusterLayer = Layer.unwrap(
  Effect.gen(function* () {
    yield* Config.NonEmptyString("CLUSTER_ProjectsHost_GATEWAY");
    yield* Config.Redacted("CLUSTER_ProjectsHost_TOKEN");
    globalThis.__ALCHEMY_RUNTIME__ = true;

    return projectRunner.pipe(
      Layer.provide(
        Layer.succeed(RuntimeContext, createHostRuntimeContext("Docker.Service")("Hub")),
      ),
      Layer.provide([Docker.providers(), Cluster.providers()]),
      Layer.provide([AlchemyContextLive, stackFromEnv]),
      Layer.provide(NodeServices.layer),
    );
  }),
);
