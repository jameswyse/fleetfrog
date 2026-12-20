import * as Docker from "@alchemy.run/docker";
import * as Cluster from "@alchemy.run/effect-cluster";
import * as Alchemy from "alchemy";
import { Config, Effect, Layer } from "effect";

import projects, { database } from "./runner.ts";

export default Alchemy.Stack(
  "FleetFrogProjects",
  { providers: Layer.merge(Docker.providers(), Cluster.providers()), state: Alchemy.localState() },
  Effect.gen(function* () {
    const bootstrap = yield* Config.Boolean("FLEETFROG_BOOTSTRAP").pipe(Config.withDefault(false));

    const image = yield* Config.NonEmptyString("FLEETFROG_IMAGE").pipe(
      Config.withDefault("fleetfrog-hub:projects"),
    );

    const data = yield* Docker.Volume("HubData");

    const hub = yield* Docker.Service(
      "Hub",
      Effect.gen(function* () {
        const { network } = yield* Cluster.Database.Database;

        if (network?.kind !== "docker") {
          return yield* Effect.die(new Error("Missing Projects overlay"));
        }

        const stack = yield* Alchemy.Stack;

        const environment = {
          FLEETFROG_HOST: "0.0.0.0",
          ALCHEMY_DIR: "/tmp/.alchemy",
          ALCHEMY_PHASE: "runtime",
          ALCHEMY_STACK_NAME: stack.name,
          ALCHEMY_STAGE: stack.stage,
        };

        return {
          image,
          replicas: 1,
          networks: [{ name: network.name }],
          volumes: [{ hostPath: data.name, containerPath: "/data" }],
          environment: bootstrap ? environment : { ...environment, FLEETFROG_PROJECTS: "cluster" },
        };
      }).pipe(Effect.provide(database)),
      Effect.void.pipe(Effect.provide(projects)),
    );

    return { hub: hub.name };
  }),
);
