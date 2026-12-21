import { randomUUID } from "node:crypto";

import { Effect, Tracer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { readSpans, traceReceiver } from "../testTraceReceiver.ts";
import { folder, setup, common, line, header } from "./testHistory.ts";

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
        fetch(url + "/client", { method: "POST", headers, body: text, signal }),
      );

      assert.equal(refused.status, 403);
    }

    assert.match(yield* history.source(machineId, { version: 3, source: key.source }), {
      folder,
    });
    assert.equal(yield* history.source(machineId, { version: 3, source: randomUUID() }), null);
    assert.deepEqual(
      yield* history
        .source(machineId, { version: 3, source: "AAAA1111-AAAA-4000-8000-111111111111" })
        .pipe(Effect.withParentSpan(invalidTrace)),
      { _tag: "Unavailable" },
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
    yield* reader.client("Usage", {});
    const next = { ...start, session: randomUUID() };
    yield* SqlClient.SqlClient.use((sql) => sql`drop table history_events`).pipe(
      Effect.provide(database),
    );
    assert.deepEqual(yield* history.append(machineId, next), { _tag: "Unavailable" });
    assert.deepEqual(yield* history.position(machineId, { ...key, session: next.session }), {
      _tag: "Position",
      position,
    });
    const error = yield* Effect.flip(reader.client("Search", { text }));
    assert.equal(error._tag, "StorageUnavailable");
    assert.notContains(JSON.stringify(error), text);
    yield* SqlClient.SqlClient.use(
      (sql) => sql`update history_sources set repository='' where id=${key.source}`,
    ).pipe(Effect.provide(database));
    assert.deepEqual(yield* history.source(machineId, { version: 3, source: key.source }), {
      _tag: "Unavailable",
    });
  }).pipe(Effect.scoped, Effect.provide(tracing));

  return { bodies, invalidTrace };
});

test(
  "failed imports and searches expose no private data in exported traces",
  liveEffect(() =>
    Effect.gen(function* () {
      const { bodies } = yield* failedRequests;

      const body = bodies.join("");
      assert.contains(body, "Projects.operation");

      assert(!/synthetic-private|private-path|exception|stacktrace|Bearer|token_hash/.test(body));
    }),
  ),
);

test(
  "history traces distinguish denied, invalid, held and unavailable outcomes",
  liveEffect(() =>
    Effect.gen(function* () {
      const { bodies, invalidTrace } = yield* failedRequests;

      const spans = readSpans(bodies);
      const names = spans.map((span) => span.name);

      for (const name of [
        "History.source",
        "History.source.Denied",
        "History.source.Unavailable",
        "History.position",
        "History.append",
        "History.append.Held",
        "History.append.Unavailable",
        "History.Sessions",
        "History.Search",
        "History.Session",
        "History.Usage",
        "Client.request.Invalid",
        "History.Search.Unavailable",
        "History.request.Conflict",
      ]) {
        assert.contains(names, name);
      }

      assert.deepEqual(
        spans
          .filter((span) => span.name === "History.Sessions.Denied")
          .map((span) => span.status.code),
        [2, 2],
      );
      assert.equal(
        spans.find((span) => span.traceId === invalidTrace.traceId)?.name,
        "History.source.Invalid",
      );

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
