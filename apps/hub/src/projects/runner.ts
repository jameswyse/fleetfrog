import * as DomainCluster from "@alchemy.run/domain/EffectCluster";
import * as Cluster from "@alchemy.run/effect-cluster";
import * as ClusterDocker from "@alchemy.run/effect-cluster/Docker";
import { Layer } from "effect";

import { Handlers, Projects } from "./model.ts";

export const database = ClusterDocker.Database("Projects");

const pool = ClusterDocker.SwarmPool("Runner", {
  replicas: 1,
  dockerfile: [
    "FROM node:26.13.1-trixie-slim",
    "WORKDIR /app",
    "COPY --chown=node:node *.mjs /app/",
    "USER node",
    "ENV NODE_ENV=production",
    'ENTRYPOINT ["node", "/app/runner.mjs"]',
  ].join("\n"),
}).pipe(Layer.provide(database));

const projects = Projects.layer(Handlers).pipe(
  Layer.provide(DomainCluster.layerEntities()),
  Layer.provide(Cluster.layerObjectHost("ProjectsHost", { main: import.meta.url, pool })),
);

export default projects;
