import { createServer, setGlobalProxyFromEnv } from "node:http";

import { NodeHttpServer } from "@effect/platform-node";
import { ConfigProvider, DateTime, Effect, Layer, Schema, Tracer } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { RpcTest } from "effect/rpc";
import { assert, test } from "ubqtest";

import { DashboardRpcs } from "@fleetfrog/protocol/dashboard/rpcs";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { DashboardAuthenticationLive } from "../auth/dashboardAuthentication.ts";
import { demoMachines } from "../demo/demoFleetData.ts";
import { machineInfo } from "../demo/demoWorld.ts";
import { HubServices } from "../hubServices.ts";
import { MachineStore } from "../machines/machineStore.ts";
import { testHubConfig } from "../testHubConfig.ts";
import { DashboardHandlers } from "./dashboardHandlers.ts";
import { DashboardTracing } from "./dashboardTracing.ts";

const dashboard = Layer.merge(DashboardHandlers, DashboardAuthenticationLive).pipe(
  Layer.provideMerge(HubServices),
  Layer.provide(testHubConfig({ demo: true })),
);

const Span = Schema.Struct({
  traceId: Schema.String,
  spanId: Schema.String,
  parentSpanId: Schema.optional(Schema.String),
  name: Schema.String,
  status: Schema.Struct({ code: Schema.Finite }),
  attributes: Schema.Tuple([]),
  events: Schema.Tuple([]),
  links: Schema.Tuple([]),
});

const ScopeSpans = Schema.Struct({ spans: Schema.Array(Span) });
const ResourceSpans = Schema.Struct({ scopeSpans: Schema.Array(ScopeSpans) });

const decodeBatch = Schema.decodeSync(
  Schema.fromJsonString(Schema.Struct({ resourceSpans: Schema.Array(ResourceSpans) })),
);

const id = MachineId.make("aaaaaaaa-0000-4000-8000-000000000000");

const rename = Effect.gen(function* () {
  const client = yield* RpcTest.makeClient(DashboardRpcs, {
    spanAttributes: { prompt: "private-prompt" },
  });

  const input = { machineId: id, customName: "private-name" };
  const rejected = yield* client.RenameMachine(input).pipe(Effect.flip);
  assert.equal(rejected._tag, "MachineNotFound");
  const machines = yield* MachineStore;
  const now = yield* DateTime.now;
  const [machine] = demoMachines;
  assert(machine);
  yield* machines.create({
    id,
    tokenHash: "private-hash",
    info: machineInfo(machine, now, "1.0.0"),
    discoveryRoots: ["/private-path"],
    pairedAt: now,
  });
  yield* client.RenameMachine(input);
  assert.equal((yield* machines.find(id)).customName, input.customName);
}).pipe(Effect.provide(dashboard));

function tracingWith(env: Record<string, string>) {
  return DashboardTracing.pipe(
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(env))),
  );
}

const receiver = Effect.gen(function* () {
  const server = yield* NodeHttpServer.make(createServer, { host: "127.0.0.1", port: 0 });
  const bodies: string[] = [];

  yield* server.serve(
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      bodies.push(yield* request.text);

      return HttpServerResponse.empty();
    }),
  );

  assert(server.address._tag !== "UnixPathAddress");
  const port = String(server.address.port);

  const tracing = tracingWith({
    FLEETFROG_TRACE_PORT: port,
    OTEL_RESOURCE_ATTRIBUTES: "tool=private-result",
  });

  return { bodies, port, tracing };
});

test(
  "sends both rename outcomes directly to the local receiver without exposing private data",
  liveEffect(() =>
    Effect.gen(function* () {
      const { bodies, tracing } = yield* receiver;
      const proxy = yield* receiver;
      yield* Effect.acquireRelease(
        Effect.sync(() => setGlobalProxyFromEnv({ HTTP_PROXY: `http://127.0.0.1:${proxy.port}` })),
        (restore) => Effect.sync(restore),
      );
      const traceId = "1234567890abcdef1234567890abcdef";
      yield* rename.pipe(
        Effect.withParentSpan(Tracer.externalSpan({ traceId, spanId: "1234567890abcdef" })),
        Effect.provide(tracing),
      );

      assert.equal(proxy.bodies.length, 0);

      const spans = bodies.flatMap((body) =>
        decodeBatch(body).resourceSpans.flatMap((resource) =>
          resource.scopeSpans.flatMap((scope) => scope.spans),
        ),
      );

      const requests = spans.filter((span) => span.name === "RenameMachine");
      assert.equal(requests.length, 2);

      for (const request of requests) {
        assert.equal(request.traceId, traceId);
        assert(request.parentSpanId);

        const children = spans.filter((span) => span.parentSpanId === request.spanId);
        const steps = ["DashboardSessions.viewer", "MachineStore.find"];

        if (request.status.code === 0) {
          steps.push("MachineStore.rename", "ActivityFeed.recordEvent");
        }

        assert.deepEqual(children.map((span) => span.name).toSorted(), steps.toSorted());
        assert(children.every((span) => span.traceId === traceId));
        assert.equal(
          children.find((span) => span.name === "MachineStore.find")?.status.code,
          request.status.code,
        );
      }

      assert.deepEqual(
        requests.map((request) => request.status.code).toSorted((a, b) => a - b),
        [0, 2],
      );
      assert(!bodies.join("").includes(id));
      assert(!/private-|exception|stacktrace|MachineNotFound/.test(bodies.join("")));
    }),
  ),
);

test(
  "drops malformed parent IDs and exception text even when the error contains private input",
  liveEffect(() =>
    Effect.gen(function* () {
      const { bodies, tracing } = yield* receiver;
      yield* Effect.die(new Error("private-input")).pipe(
        Effect.withSpan("RenameMachine", {
          kind: "server",
          parent: Tracer.externalSpan({ traceId: "private-trace", spanId: "private-parent" }),
        }),
        Effect.exit,
        Effect.provide(tracing),
      );
      const body = bodies.join("");
      assert(body.includes("RenameMachine"));
      assert(!/private-|exception|stacktrace/.test(body));
    }),
  ),
);

test(
  "keeps trace export off unless the hub operator opts in",
  liveEffect(() =>
    Effect.gen(function* () {
      const { bodies, port } = yield* receiver;
      yield* rename.pipe(
        Effect.provide(tracingWith({ OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${port}` })),
      );
      assert.equal(bodies.length, 0);
    }),
  ),
);
