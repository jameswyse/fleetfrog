// @effect-diagnostics anyUnknownInErrorContext:off -- Alchemy types hosted entities and object calls loosely
import * as DomainCluster from "@alchemy.run/domain/EffectCluster";
import * as Cluster from "@alchemy.run/effect-cluster";
import { RunnerHost } from "@alchemy.run/effect-cluster/Host";
import { NodeCrypto, NodeServices } from "@effect/platform-node";
import { PgClient } from "@effect/sql-pg";
import * as Provider from "alchemy/Provider";
import { stackConstant } from "alchemy/Runtime/Bootstrap";
import { type Namespace, ObjectHost } from "alchemy/Workers/ObjectHost";
import { ConfigProvider, Effect, Layer, Option, Redacted } from "effect";
import { ClusterWorkflowEngine, RunnerAddress, Sharding, SingleRunner } from "effect/cluster";
import { SqlClient } from "effect/sql";

import { Handlers, Projects } from "@fleetfrog/domain/Projects.model";

import { databaseLogin } from "../persistence/database.ts";

import type { HostedEntity } from "@alchemy.run/effect-cluster";
import type { WorkflowEngine } from "effect/workflow";

// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Alchemy reads the pool only while deploying
const noPool = Layer.empty as Cluster.PoolLayer;

const callableOutsideCluster = Layer.effect(ObjectHost)(
  Effect.gen(function* () {
    const host = yield* ObjectHost;
    const { runner } = yield* Cluster.ClusterObjects;

    if (runner === undefined) {
      return yield* Effect.die(new Error("The project runner isn't hosted by this process."));
    }

    const sharding = Effect.map(runner.joined, (joined) => joined.sharding);

    const callable = (objects: Namespace): Namespace => ({
      getByName: (name) =>
        new Proxy(objects.getByName(name), {
          get:
            (stub, method: string) =>
            (...args: ReadonlyArray<unknown>) => {
              const call = stub[method]?.(...args);

              return Effect.isEffect(call)
                ? Effect.provideServiceEffect(call, Sharding.Sharding, sharding)
                : call;
            },
        }),
    });

    const declare = Effect.fnUntraced(function* (...declaration: Parameters<typeof host.declare>) {
      return callable(yield* host.declare(...declaration));
    });

    const lookup = (name: string) => {
      const objects = host.lookup?.(name);

      return objects && callable(objects);
    };

    return ObjectHost.of({ ...host, declare, lookup });
  }),
);

const model = Projects.layer(Handlers).pipe(
  Layer.provide(DomainCluster.layerEntities({ retention: { receipts: "forever" } })),
  Layer.provide(
    callableOutsideCluster.pipe(
      Layer.provideMerge(
        Cluster.layerObjectHost("ProjectsHost", { main: import.meta.url, pool: noPool }),
      ),
    ),
  ),
  Layer.provide([
    Layer.effect(Cluster.Providers, Provider.collection([])),
    stackConstant("FleetFrogProjects", "v1"),
    NodeServices.layer,
  ]),
);

type ClusterServices = Sharding.Sharding | WorkflowEngine.WorkflowEngine;

const runEntity = ({ entity, instance, context, options }: HostedEntity) =>
  entity
    .toLayer(
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Alchemy leaves the handlers of a hosted entity untyped
      Effect.provide(instance, context) as Effect.Effect<never, never, Sharding.Sharding>,
      options,
    )
    .pipe(Layer.provide(Layer.succeedContext(context)));

const createSchema = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [found] = yield* sql`select to_regnamespace('runner') is not null as created`;

  if (!found?.created) {
    yield* sql`create schema runner`;
  }
});

export const projectRunner = Layer.effectContext(
  Effect.gen(function* () {
    globalThis.__ALCHEMY_RUNTIME__ = true;
    yield* createSchema;

    const login = yield* databaseLogin;
    const url = new URL(Redacted.value(login.url));

    if (login.password) {
      url.searchParams.set("password", Redacted.value(login.password));
    }

    url.searchParams.set("options", "-c search_path=runner,public");
    const runnerUrl = Redacted.make(url.href);

    const storage = ConfigProvider.layerAdd(
      ConfigProvider.fromUnknown({ CLUSTER_DATABASE_URL: Redacted.value(runnerUrl) }),
      { asPrimary: true },
    );

    const hosted: Array<Layer.Layer<never, never, ClusterServices>> = [];

    const host = (entity: HostedEntity, joined: Layer.Layer<never, never, ClusterServices>) =>
      Effect.sync(() => {
        hosted.push(runEntity(entity), joined);
      });

    const projects = yield* Layer.build(
      model.pipe(Layer.provide(Layer.succeed(RunnerHost, { host })), Layer.provide(storage)),
    );

    const cluster = SingleRunner.layer({
      shardingConfig: { runnerAddress: Option.some(RunnerAddress.make("hub", 1)) },
    }).pipe(Layer.provide([PgClient.layer({ url: runnerUrl }), NodeCrypto.layerDigest]));

    yield* Layer.build(
      Layer.mergeAll(Layer.empty, ...hosted).pipe(
        Layer.provide([ClusterWorkflowEngine.layer, storage]),
        Layer.provide(cluster),
      ),
    );

    return projects;
  }),
);
