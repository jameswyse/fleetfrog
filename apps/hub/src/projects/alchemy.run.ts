import * as Docker from "@alchemy.run/docker";
import * as Cluster from "@alchemy.run/effect-cluster";
import * as Alchemy from "alchemy";
import { Config, Effect, Layer } from "effect";

import projects, { network } from "./runner.ts";

export default Alchemy.Stack(
  "FleetFrogProjects",
  { providers: Layer.merge(Docker.providers(), Cluster.providers()), state: Alchemy.localState() },
  Effect.gen(function* () {
    const bootstrap = yield* Config.Boolean("FLEETFROG_BOOTSTRAP").pipe(Config.withDefault(false));

    const image = yield* Config.NonEmptyString("FLEETFROG_IMAGE");
    const stack = yield* Alchemy.Stack;

    const environment = {
      FLEETFROG_HOST: "0.0.0.0",
      ALCHEMY_DIR: "/tmp/.alchemy",
      ALCHEMY_PHASE: "runtime",
      ALCHEMY_STACK_NAME: stack.name,
      ALCHEMY_STAGE: stack.stage,
    };

    const hub = yield* Docker.Service(
      "Hub",
      {
        image,
        replicas: 1,
        networks: [network],
        volumes: [{ hostPath: "fleetfrog-hub", containerPath: "/data" }],
        environment: bootstrap ? environment : { ...environment, FLEETFROG_PROJECTS: "cluster" },
      },
      Effect.void.pipe(Effect.provide(projects)),
    );

    return { hub: hub.name };
  }),
);
