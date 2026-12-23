import { NodeHttpServer } from "@effect/platform-node";
import { Effect, Layer, Schema } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { Rpc, RpcGroup, RpcSerialization, RpcServer } from "effect/rpc";
import { assert, test } from "ubqtest";

import { clientPath, makeClient } from "@fleetfrog/protocol/dashboard/clientApi";
import { ProjectSnapshot } from "@fleetfrog/protocol/projects";
import { liveEffect } from "@fleetfrog/testing/effectTest";

const orchard = { projects: [], machines: [], repositories: [] };

const NewerRpcs = RpcGroup.make(
  Rpc.make("ReadProjects", {
    payload: {},
    success: Schema.Struct({ ...ProjectSnapshot.fields, addedLater: Schema.String }),
  }),
);

const NewerHub = HttpRouter.serve(
  RpcServer.layerHttp({ group: NewerRpcs, path: clientPath, protocol: "http" }).pipe(
    Layer.provide([
      NewerRpcs.toLayer({
        ReadProjects: () => Effect.succeed({ ...orchard, addedLater: "Harvest" }),
      }),
      RpcSerialization.layerNdjson,
    ]),
  ),
  { disableLogger: true, disableListenLog: true },
).pipe(Layer.provideMerge(NodeHttpServer.layerTest));

test(
  "a client reads a reply that a newer hub added a field to",
  liveEffect(() =>
    Effect.gen(function* () {
      const { address } = yield* HttpServer.HttpServer;
      const client = yield* makeClient({ url: HttpServer.formatAddress(address), headers: {} });

      assert.deepEqual(yield* client("ReadProjects", {}), orchard);
    }).pipe(Effect.provide(NewerHub)),
  ),
);
