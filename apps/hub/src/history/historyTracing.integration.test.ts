import { randomUUID } from "node:crypto";

import { Effect, Tracer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { readSpans, traceReceiver } from "../testTraceReceiver.ts";
import { setup, common, line, header, usageRead } from "./testHistory.ts";

const failedRequests = Effect.gen(function* () {
  const { tracing, bodies } = yield* traceReceiver;

  const invalidTrace = Tracer.externalSpan({
    traceId: "0123456789abcdef0123456789abcdef",
    spanId: "1234567890abcdef",
  });

  yield* Effect.gen(function* () {
    const { history, machineId, reader, key, position, database, owner, rpc, url, project } =
      yield* setup;

    const text = "synthetic-private-fault";
    assert.equal(
      (yield* rpc(owner, { _tag: "Move", from: randomUUID(), session: randomUUID(), project }))
        .outcome,
      "Conflict",
    );

    for (const cookie of ["", owner]) {
      assert.equal((yield* rpc(cookie, { _tag: "Sessions" }, randomUUID())).outcome, "Denied");
    }

    for (const headers of [
      { "content-type": "text/plain" },
      { "content-type": "application/x-ndjson", origin: "https://synthetic-private.invalid" },
    ]) {
      const refused = yield* Effect.promise((signal) =>
        fetch(url + "/client", {
          method: "POST",
          headers: {
            ...headers,
            traceparent: `00-${invalidTrace.traceId}-${invalidTrace.spanId}-00`,
            baggage: "secret=synthetic-private-baggage",
          },
          body: text,
          signal,
        }),
      );

      assert.equal(refused.status, 403);
    }

    assert.deepEqual(
      yield* history
        .position(machineId, { ...key, session: "synthetic-private-session" })
        .pipe(Effect.withParentSpan(invalidTrace)),
      { _tag: "Denied" },
    );

    const start = {
      ...key,
      position,
      target: 3,
      pieces: [
        header,
        line({ ...common, kind: "user", body: text }),
        line({ ...common, kind: "result", call: "one", body: "synthetic-private-output" }),
      ],
    };

    assert.equal(
      (yield* rpc(owner, { _tag: "Search", text, before: "synthetic-private-cursor" })).outcome,
      "Defect",
    );
    assert.deepEqual(
      yield* history.append(machineId, { ...start, pieces: ["synthetic-private-invalid\n"] }),
      { _tag: "Held" },
    );
    assert.equal((yield* history.append(machineId, start))._tag, "Position");
    assert.match((yield* reader.client("Search", { text: "synthetic-private-output" })).hits, [
      { ordinal: 2 },
    ]);
    yield* reader.client("Sessions", {});
    yield* reader.client("Session", { session: key.session });
    yield* reader.client("Usage", usageRead);
    const next = { ...start, session: randomUUID() };
    yield* SqlClient.SqlClient.use(
      (sql) => sql`alter table history_events rename to offline_events`,
    ).pipe(Effect.provide(database));
    assert.deepEqual(yield* history.append(machineId, next), { _tag: "Unavailable" });
    assert.deepEqual(yield* history.position(machineId, { ...key, session: next.session }), {
      _tag: "Position",
      position,
    });
    const error = yield* Effect.flip(reader.client("Search", { text }));
    assert.equal(error._tag, "StorageUnavailable");
    assert.notContains(JSON.stringify(error), text);
  }).pipe(Effect.scoped, Effect.provide(tracing));

  return { bodies, invalidTrace };
});

test(
  "failed imports and searches expose no private data in exported traces",
  liveEffect(() =>
    Effect.gen(function* () {
      const { bodies } = yield* failedRequests;

      const body = bodies.join("");
      assert.contains(body, "Projects.authorize");

      assert(!/synthetic-private|private-path|exception|stacktrace|Bearer|token_hash/.test(body));
    }),
  ),
);

test(
  "history traces distinguish denied, held and unavailable outcomes",
  liveEffect(() =>
    Effect.gen(function* () {
      const { bodies, invalidTrace } = yield* failedRequests;

      const spans = readSpans(bodies);
      const names = spans.map((span) => span.name);

      for (const name of [
        "History.positions",
        "History.append",
        "History.append.Held",
        "History.append.Unavailable",
        "History.Sessions",
        "History.Search",
        "History.Session",
        "History.Usage",
        "Client.request.Invalid",
        "History.Search.Unavailable",
        "History.Move.Conflict",
      ]) {
        assert.contains(names, name);
      }

      assert.deepEqual(
        spans
          .filter((span) => span.name === "History.Sessions.Denied")
          .map((span) => span.status.code),
        [2, 2],
      );
      assert(!spans.some((span) => span.traceId === invalidTrace.traceId));
      assert.contains(names, "HTTP POST");
      assert.contains(names, "History.positions.Denied");
      assert.contains(names, "SQL advisory lock");
      assert(spans.some((span) => span.name === "sql.transaction" && span.attributes.length === 1));
      assert(spans.some((span) => span.name.startsWith("SQL ") && span.status.code === 2));

      assert.equal(
        spans.find((span) => span.name === "History.Search.Unavailable")?.status.code,
        2,
      );
    }),
  ),
);

test(
  "the append span owns its transaction and search has no unrelated parent",
  liveEffect(() =>
    Effect.gen(function* () {
      const { bodies } = yield* failedRequests;

      const spans = readSpans(bodies);

      assert.equal(spans.find((span) => span.name === "History.Search")?.parentSpanId, undefined);
      const append = spans.find((span) => span.name === "History.append");
      assert(append);
      assert(
        spans.some(
          (span) =>
            span.name === "History.transaction" &&
            span.parentSpanId === append.spanId &&
            span.traceId === append.traceId,
        ),
      );
    }),
  ),
);
