import { randomUUID } from "node:crypto";

import * as Docker from "@alchemy.run/docker";
import * as Cluster from "@alchemy.run/effect-cluster";
import * as Alchemy from "alchemy";
import { Config, Effect, Layer } from "effect";

import projectRunner, { network } from "./projectRunner.ts";

export default Alchemy.Stack(
  "FleetFrogProjects",
  { providers: Layer.merge(Docker.providers(), Cluster.providers()), state: Alchemy.localState() },
  Effect.gen(function* () {
    const mode = yield* Config.Literals(["bootstrap", "private", "publish"], "FLEETFROG_MODE");

    const image = yield* Config.NonEmptyString("FLEETFROG_IMAGE");
    const library = yield* Config.NonEmptyString("FLEETFROG_LIBRARY");
    const stack = yield* Alchemy.Stack;
    const access = yield* Docker.Network("HubAccess", { driver: "overlay" });

    const environment = {
      FLEETFROG_HOST: "0.0.0.0",
      FLEETFROG_AGENT_PORT: "17421",
      FLEETFROG_LIBRARY_DIR: "/library",
      FLEETFROG_DATABASE_URL: yield* Config.Redacted("FLEETFROG_DATABASE_URL"),
      ALCHEMY_DIR: "/tmp/.alchemy",
      ALCHEMY_PHASE: "runtime",
      ALCHEMY_STACK_NAME: stack.name,
      ALCHEMY_STAGE: stack.stage,
    };

    const hub = yield* Docker.Service(
      "Hub",
      {
        image,
        labels: { "fleetfrog.deployment": randomUUID() },
        replicas: 1,
        networks: mode === "publish" ? [network, { name: access.name }] : [network],
        volumes: [
          { hostPath: "fleetfrog-hub", containerPath: "/data" },
          { hostPath: library, containerPath: "/library" },
        ],
        ports:
          mode === "publish"
            ? [
                { internal: 7420, external: 17420, mode: "host" },
                { internal: 17421, external: 17421, mode: "host" },
              ]
            : [],
        environment:
          mode === "bootstrap" ? { ...environment, FLEETFROG_PROJECTS: "memory" } : environment,
      },
      Effect.void.pipe(Effect.provide(projectRunner)),
    );

    return { hub: hub.name };
  }),
);
