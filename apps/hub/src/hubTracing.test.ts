import { createServer, setGlobalProxyFromEnv } from "node:http";

import { NodeHttpServer } from "@effect/platform-node";
import { ConfigProvider, DateTime, Effect, Layer, Tracer } from "effect";
import { RpcTest } from "effect/rpc";
import { assert, test } from "ubqtest";

import { AgentRpcs } from "@fleetfrog/protocol/agent/rpcs";
import { DashboardRpcs } from "@fleetfrog/protocol/dashboard/rpcs";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { AgentAuthenticationLive } from "./agents/agentAuthenticationLive.ts";
import { AgentHandlers } from "./agents/agentHandlers.ts";
import { DashboardAuthenticationLive } from "./auth/dashboardAuthenticationLive.ts";
import { DashboardHandlers } from "./dashboard/dashboardHandlers.ts";
import { demoMachines } from "./demo/demoFleetData.ts";
import { machineInfo } from "./demo/demoWorld.ts";
import { HubServices } from "./hubServices.ts";
import { diagnostic, HubTracing } from "./hubTracing.ts";
import { MachineStore } from "./machines/machineStore.ts";
import { testHubConfig } from "./testHubConfig.ts";
import { readSpans, traceReceiver } from "./testTraceReceiver.ts";

const dashboard = Layer.merge(DashboardHandlers, DashboardAuthenticationLive).pipe(
  Layer.provideMerge(HubServices),
  Layer.provide(testHubConfig({ demo: true, authModeOverride: "none" })),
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
    owner: null,
    purpose: null,
    features: { repositories: true, sessions: true },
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
  return HubTracing.pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(env))));
}

test(
  "sends both rename outcomes directly to the local receiver without exposing private data",
  liveEffect(() =>
    Effect.gen(function* () {
      const { bodies, tracing } = yield* traceReceiver;
      const proxy = yield* traceReceiver;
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

      const spans = readSpans(bodies);
      const requests = spans.filter((span) => span.name === "RenameMachine");
      assert.equal(requests.length, 2);

      for (const request of requests) {
        assert.equal(request.traceId, traceId);
        assert(request.parentSpanId);

        const children = spans.filter((span) => span.parentSpanId === request.spanId);
        const steps = ["DashboardSessions.viewer", "MachineStore.findForChange"];

        if (request.status.code === 0) {
          steps.push("MachineStore.rename", "AuditLog.record");
        }

        assert.deepEqual(children.map((span) => span.name).toSorted(), steps.toSorted());
        assert(children.every((span) => span.traceId === traceId));
        assert.equal(
          children.find((span) => span.name === "MachineStore.findForChange")?.status.code,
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
      const { bodies, tracing } = yield* traceReceiver;
      yield* Effect.void.pipe(
        Effect.withSpan("RenameMachine", { kind: "server" }),
        Effect.provide(tracing),
      );
      yield* Effect.die(new Error("private-input")).pipe(
        Effect.withSpan("RenamedOperation", {
          ...diagnostic("rename"),
          kind: "server",
          parent: Tracer.externalSpan({ traceId: "private-trace", spanId: "private-parent" }),
        }),
        Effect.exit,
        Effect.provide(tracing),
      );
      const body = bodies.join("");
      assert(body.includes("RenamedOperation"));
      assert(!body.includes("RenameMachine"));
      assert(!/private-|exception|stacktrace/.test(body));
    }),
  ),
);

test(
  "the hub traces a refused pairing without private data or a missing parent span",
  liveEffect(() =>
    Effect.gen(function* () {
      const { bodies, tracing } = yield* traceReceiver;
      const traceId = "0123456789abcdef0123456789abcdef";

      const agents = Layer.merge(AgentHandlers, AgentAuthenticationLive).pipe(
        Layer.provide(HubServices),
        Layer.provide(testHubConfig({ demo: true, authModeOverride: "none" })),
      );

      yield* Effect.gen(function* () {
        const client = yield* RpcTest.makeClient(AgentRpcs, {
          spanAttributes: { "fleetfrog.outcome": "private-result", unrelated: true },
        });

        const missing = yield* client
          .HistoryPositions({ session: "private-session" })
          .pipe(Effect.flip);

        assert.equal(missing._tag, "Unauthorised");

        const reply = yield* client
          .HistoryBatch(
            { pieces: ["private-data"] },
            {
              headers: { authorization: "Bearer private-fixture" },
            },
          )
          .pipe(Effect.flip);

        assert.equal(reply._tag, "Unauthorised");
      }).pipe(
        Effect.withParentSpan(Tracer.externalSpan({ traceId, spanId: "1234567890abcdef" })),
        Effect.scoped,
        Effect.provide([agents, tracing]),
      );

      const spans = readSpans(bodies);
      assert.match(spans, [
        { traceId, name: "HistoryPositions.Denied", status: { code: 2 } },
        { traceId, name: "HistoryBatch.Denied", status: { code: 2 } },
      ]);
      assert(spans.every((span) => span.parentSpanId === undefined));
      assert(!/private-|Unauthorised|Bearer|exception/.test(bodies.join("")));
    }),
  ),
);

test(
  "interrupted history requests keep their outcome and discard unknown labels",
  liveEffect(() =>
    Effect.gen(function* () {
      const { bodies, tracing } = yield* traceReceiver;

      const attributes = {
        "history.read": "private-operation",
        "fleetfrog.outcome": "private-reason",
        unrelated: true,
      };

      yield* Effect.forEach([Effect.void, Effect.interrupt], (operation) =>
        operation.pipe(
          Effect.withSpan("History.request", { ...diagnostic("historyRequest"), attributes }),
          Effect.exit,
        ),
      ).pipe(Effect.provide(tracing));
      assert.deepEqual(
        readSpans(bodies).map((span) => span.name),
        ["History.request", "History.request.Interrupted"],
      );
      assert.notContains(bodies.join(""), "private-");
    }),
  ),
);

test(
  "a truncated 503 from the trace receiver still prompts a retry",
  liveEffect(() =>
    Effect.gen(function* () {
      let attempts = 0;

      const server = yield* NodeHttpServer.make(
        () =>
          createServer((request, response) => {
            request.resume();
            attempts++;

            if (attempts === 1) {
              response.writeHead(503, { "content-length": 20, connection: "close" });
            }

            response.end("{}");
          }),
        { host: "127.0.0.1", port: 0 },
      );

      assert(server.address._tag !== "UnixPathAddress");
      const tracing = tracingWith({ FLEETFROG_TRACE_PORT: String(server.address.port) });
      yield* Effect.void.pipe(
        Effect.withSpan("History.request", diagnostic("historyRequest")),
        Effect.provide(tracing),
      );
      assert.equal(attempts, 2);
    }),
  ),
);

test(
  "keeps trace export off unless the hub operator opts in",
  liveEffect(() =>
    Effect.gen(function* () {
      const { bodies, port } = yield* traceReceiver;
      yield* rename.pipe(
        Effect.provide(tracingWith({ OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${port}` })),
      );
      assert.equal(bodies.length, 0);
    }),
  ),
);
