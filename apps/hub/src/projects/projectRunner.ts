import * as DomainCluster from "@alchemy.run/domain/EffectCluster";
import * as Cluster from "@alchemy.run/effect-cluster";
import * as ClusterDocker from "@alchemy.run/effect-cluster/Docker";
import { Config, Layer, Schema } from "effect";

import { Handlers, Projects } from "@fleetfrog/domain/Projects.model";

export const network = { name: "fleetfrog-private" };

const database = Cluster.Database.fromUrl({
  url: Config.schema(Schema.Redacted(Schema.NonEmptyString), "CLUSTER_DATABASE_URL"),
}).pipe(Layer.orDie);

const pool = ClusterDocker.SwarmPool("Runner", {
  replicas: 1,
  network,
  dockerfile: [
    "FROM node:26.13.1-trixie-slim",
    "WORKDIR /app",
    "COPY --chown=node:node *.mjs /app/",
    "USER node",
    "ENV NODE_ENV=production",
    'ENTRYPOINT ["sh", "-ec", ": ${CLUSTER_GATEWAY_TOKEN:?} ${CLUSTER_DATABASE_URL:?} && exec node /app/runner.mjs"]',
  ].join("\n"),
}).pipe(Layer.provide(database));

const projectRunner = Projects.layer(Handlers).pipe(
  Layer.provide(DomainCluster.layerEntities({ retention: { receipts: "forever" } })),
  Layer.provide(Cluster.layerObjectHost("ProjectsHost", { main: import.meta.url, pool })),
);

export default projectRunner;
