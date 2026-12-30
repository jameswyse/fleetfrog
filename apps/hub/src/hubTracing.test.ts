import { createServer, setGlobalProxyFromEnv } from "node:http";

import { NodeHttpServer } from "@effect/platform-node";
import { ConfigProvider, DateTime, Effect, Fiber, Latch, Layer, Stream, Tracer } from "effect";
import { RpcTest } from "effect/rpc";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { AgentRpcs } from "@fleetfrog/protocol/agent/rpcs";
import { DashboardRpcs } from "@fleetfrog/protocol/dashboard/rpcs";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { AgentAuthenticationLive } from "./agents/agentAuthenticationLive.ts";
import { AgentHandlers } from "./agents/agentHandlers.ts";
import { DashboardAuthenticationLive } from "./auth/dashboardAuthenticationLive.ts";
import { installation } from "./client/testInstallation.ts";
import { DashboardHandlers } from "./dashboard/dashboardHandlers.ts";
import { demoMachines } from "./demo/demoFleetData.ts";
import { machineInfo } from "./demo/demoWorld.ts";
import { HubServices } from "./hubServices.ts";
import { diagnostic, HubTracing, TraceControl } from "./hubTracing.ts";
import { MachineStore } from "./machines/machineStore.ts";
import { outliveFailures } from "./persistence/repeatInBackground.ts";
import { overlapWrites, TestDatabase } from "./persistence/testDatabase.ts";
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
      assert.equal(new Set(requests.map((request) => request.traceId)).size, 2);

      for (const request of requests) {
        assert.notEqual(request.traceId, traceId);
        assert.equal(request.parentSpanId, undefined);

        const children = spans.filter(
          (span) =>
            span.traceId === request.traceId &&
            !span.name.startsWith("SQL ") &&
            span.name !== "sql.transaction" &&
            span !== request,
        );

        const steps = ["DashboardSessions.viewer", "MachineStore.findForChange"];

        if (request.status.code === 0) {
          steps.push("MachineStore.rename", "AuditLog.record");
        }

        assert.deepEqual(children.map((span) => span.name).toSorted(), steps.toSorted());
        assert(
          spans.some((span) => span.traceId === request.traceId && span.name.startsWith("SQL ")),
        );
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
        Effect.withSpan("private-unregistered", { kind: "server" }),
        Effect.provide(tracing),
      );
      yield* Effect.die(new Error("private-input")).pipe(
        Effect.withSpan("RenameMachine", {
          ...diagnostic("rename"),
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

        yield* client.Heartbeat().pipe(Effect.flip);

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

      const spans = readSpans(bodies).filter((span) => span.name.endsWith(".Denied"));
      assert.match(spans, [
        { name: "Heartbeat.Denied", status: { code: 2 } },
        { name: "HistoryPositions.Denied", status: { code: 2 } },
        { name: "HistoryBatch.Denied", status: { code: 2 } },
      ]);
      assert(spans.every((span) => span.parentSpanId === undefined && span.traceId !== traceId));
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

test(
  "a background pass owns its transaction and exports only connection timing on success and failure",
  liveEffect(() =>
    Effect.gen(function* () {
      const { bodies, tracing } = yield* traceReceiver;
      const traceId = "fedcba9876543210fedcba9876543210";

      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;

        const run = sql.withTransaction(
          Effect.gen(function* () {
            yield* sql`select ${"private-input"}::text as "private-label"`;
            yield* sql`select ${"private-error"}::integer`;
          }),
        );

        yield* outliveFailures(run, "Checking the Library's files");
        yield* outliveFailures(
          sql.withTransaction(
            sql.withTransaction(sql`lock table machine_groups in share mode`.pipe(Effect.asVoid)),
          ),
          "Checking machine groups",
        );
      }).pipe(
        Effect.withParentSpan(
          Tracer.externalSpan({ traceId, spanId: "fedcba9876543210", sampled: false }),
        ),
        Effect.provide([TestDatabase, tracing]),
      );

      const spans = readSpans(bodies);
      const job = spans.find((span) => span.name === "Checking the Library's files");
      assert(job);
      assert.equal(job.status.code, 2);
      assert.equal(job.parentSpanId, undefined);

      const transaction = spans.find(
        (span) => span.name === "sql.transaction" && span.parentSpanId === job.spanId,
      );

      assert(transaction);
      assert.equal(transaction.attributes.length, 1);
      const statements = spans.filter((span) => span.parentSpanId === transaction.spanId);
      assert.deepEqual(
        statements.map(({ name, status }) => [name, status.code]),
        [
          ["SQL BEGIN", 0],
          ["SQL SELECT", 0],
          ["SQL SELECT", 2],
          ["SQL ROLLBACK", 0],
        ],
      );
      assert(statements.every((span) => span.traceId === job.traceId));
      const success = spans.find((span) => span.name === "Checking machine groups");
      assert(success);
      assert.equal(success.status.code, 0);
      assert.deepEqual(
        spans
          .filter((span) => span.traceId === success.traceId && span.name.startsWith("SQL "))
          .map((span) => span.name),
        [
          "SQL BEGIN",
          "SQL SAVEPOINT",
          "SQL LOCK machine_groups",
          "SQL RELEASE SAVEPOINT",
          "SQL COMMIT",
        ],
      );
      const body = bodies.join("");
      assert.notContains(body, traceId);
      assert(
        !/private-|sandbox_|postgres|exception|stacktrace|invalid input syntax|db.query.text|db.namespace|server.address/.test(
          body,
        ),
      );
    }),
  ),
);

test(
  "exports sanitised requests to the configured OTLP path without following redirects",
  liveEffect(() =>
    Effect.gen(function* () {
      const other = yield* traceReceiver;
      const paths: Array<string | undefined> = [];
      const bodies: Array<string> = [];

      const server = yield* NodeHttpServer.make(
        () =>
          createServer((request, response) => {
            paths.push(request.url);
            let body = "";
            request.setEncoding("utf8");
            request.on("data", (chunk: string) => {
              body += chunk;
            });
            request.on("end", () => {
              bodies.push(body);
              response.writeHead(307, {
                location: `http://127.0.0.1:${other.port}/private-redirection`,
              });
              response.end();
            });
          }),
        { host: "127.0.0.1", port: 0 },
      );

      assert(server.address._tag !== "UnixPathAddress");
      const path = "/insert/opentelemetry/v1/traces";

      const tracing = tracingWith({
        OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: `http://localhost:${server.address.port}${path}`,
        OTEL_RESOURCE_ATTRIBUTES: "owner=private-owner",
        OTEL_EXPORTER_OTLP_HEADERS: "authorization=private-token",
      });

      yield* Effect.gen(function* () {
        const control = yield* TraceControl;

        const record = Effect.void.pipe(
          Effect.withSpan("History.request", diagnostic("historyRequest")),
        );

        yield* record;
        yield* control.set(true);
        yield* record;
        yield* Effect.die(new Error("private-error")).pipe(
          Effect.withSpan("History.request", diagnostic("historyRequest")),
          Effect.exit,
        );
        yield* control.set(false);
        yield* record;
      }).pipe(Effect.provide(tracing));
      assert.deepEqual(paths, [path]);
      assert.equal(other.bodies.length, 0);
      assert.notContains(bodies.join(""), "private-");
      const requests = readSpans(bodies).filter((span) => span.name === "History.request");
      assert.deepEqual(
        requests.map(({ status }) => status.code).toSorted((a, b) => a - b),
        [0, 2],
      );
    }),
  ),
);

test(
  "a missing Library item keeps its request name without reporting an outage",
  liveEffect(() =>
    Effect.gen(function* () {
      const { bodies, tracing } = yield* traceReceiver;
      const item = "aaaaaaaa-0000-4000-8000-000000000000";

      yield* Effect.gen(function* () {
        const { signIn, rpc } = yield* installation;
        const cookie = yield* signIn("private-owner");
        assert.equal(
          (yield* rpc(cookie, { _tag: "LibraryItem", item })).outcome,
          "LibraryItemMissing",
        );
      }).pipe(Effect.scoped, Effect.provide(tracing));

      assert.deepEqual(
        readSpans(bodies)
          .map((span) => span.name)
          .filter((name) => name.startsWith("Library.LibraryItem")),
        ["Library.LibraryItem"],
      );
      assert.notContains(bodies.join(""), item);
      assert.notContains(bodies.join(""), "LibraryItemMissing");
    }),
  ),
);

test(
  "cancelling a blocked read marks both its statement and its transaction interrupted",
  liveEffect(() =>
    Effect.gen(function* () {
      const { bodies, tracing } = yield* traceReceiver;
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const cancel = yield* Latch.make(false);
        const finished = yield* Latch.make(false);

        const read = sql
          .withTransaction(sql`select * from machine_groups`)
          .pipe(
            Effect.withSpan("History.request", diagnostic("historyRequest")),
            Effect.raceFirst(cancel.await),
            Effect.ensuring(finished.open),
          );

        yield* overlapWrites(
          sql`lock table machine_groups in access exclusive mode`,
          read,
          cancel.open.pipe(Effect.andThen(finished.await)),
        );
      }).pipe(Effect.provide([TestDatabase, tracing]));

      const spans = readSpans(bodies);
      assert.deepEqual(
        spans
          .filter(
            (span) =>
              span.name.includes("machine_groups") || span.name.startsWith("sql.transaction"),
          )
          .map((span) => span.name)
          .toSorted(),
        ["SQL SELECT machine_groups.Interrupted", "sql.transaction.Interrupted"],
      );
    }),
  ),
);

test(
  "a partial rejection does not count as a successful export and switching off precedes the final flush",
  liveEffect(() =>
    Effect.gen(function* () {
      const flushing = Promise.withResolvers<() => void>();
      let first = true;

      const server = yield* NodeHttpServer.make(
        () =>
          createServer((request, response) => {
            request.resume();

            if (first) {
              first = false;
              response.end(
                JSON.stringify({
                  partialSuccess: { rejectedSpans: "1", errorMessage: "private-detail" },
                }),
              );
            } else {
              flushing.resolve(() => response.end("{}"));
            }
          }),
        { host: "127.0.0.1", port: 0 },
      );

      assert(server.address._tag !== "UnixPathAddress");

      const tracing = tracingWith({
        OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: `http://127.0.0.1:${server.address.port}/v1/traces`,
      });

      yield* Effect.gen(function* () {
        const control = yield* TraceControl;

        const record = Effect.void.pipe(
          Effect.withSpan("History.request", diagnostic("historyRequest")),
        );

        yield* control.set(true);
        yield* record.pipe(Effect.repeat({ times: 999 }));
        yield* control.changes.pipe(
          Stream.filter((value) => value.failure !== null),
          Stream.runHead,
          Effect.timeout("8 seconds"),
        );
        const rejected = yield* control.read;
        assert.equal(rejected.failure?.status, 200);
        assert.equal(rejected.lastSent, null);
        assert.notContains(JSON.stringify(rejected), "private-detail");

        yield* record;
        const stopping = yield* control.set(false).pipe(Effect.forkChild);

        const finish = yield* Effect.promise(() => flushing.promise).pipe(
          Effect.timeout("4 seconds"),
        );

        const draining = yield* control.read;
        finish();
        assert.equal(draining.enabled, false);
        yield* Fiber.join(stopping);
        assert((yield* control.read).lastSent);
      }).pipe(Effect.provide(tracing));
    }),
  ),
);

for (const [name, status, body, accepted] of [
  ["empty 200", 200, "", true],
  ["empty 204", 204, "", true],
  ["JSON acknowledgement", 200, "{}", true],
  ["HTML sign-in page", 200, "<html>Sign in</html>", false],
  [
    "oversized rejection",
    200,
    JSON.stringify({ partialSuccess: { rejectedSpans: "1", errorMessage: "x".repeat(65536) } }),
    false,
  ],
] as const) {
  test(
    `trace delivery with ${name} counts as ${accepted ? "sent" : "failed"}`,
    liveEffect(() =>
      Effect.gen(function* () {
        const server = yield* NodeHttpServer.make(
          () =>
            createServer((request, response) => {
              request.resume();
              response.writeHead(status).end(body);
            }),
          { host: "127.0.0.1", port: 0 },
        );

        assert(server.address._tag !== "UnixPathAddress");

        const tracing = tracingWith({
          OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: `http://127.0.0.1:${server.address.port}/v1/traces`,
        });

        yield* Effect.gen(function* () {
          const control = yield* TraceControl;
          yield* control.set(true);
          yield* Effect.void.pipe(Effect.withSpan("History.request", diagnostic("historyRequest")));
          yield* control.set(false);

          const result = yield* control.read;
          assert.equal(result.lastSent !== null, accepted);
          assert.equal(result.failure?.status, accepted ? undefined : status);
        }).pipe(Effect.provide(tracing));
      }),
    ),
  );
}
