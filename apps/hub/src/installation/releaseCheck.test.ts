import { NodeFileSystem } from "@effect/platform-node";
import { DateTime, Effect, FileSystem, Layer, Queue, Schema, SubscriptionRef } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { hubVersion } from "../hubBuild.ts";
import { TestDatabase } from "../persistence/testDatabase.ts";
import { testHubConfig } from "../testHubConfig.ts";
import { ReleaseCheck } from "./releaseCheck.ts";

import type { HttpClientRequest } from "effect/http";

const prepare = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const dataDirectory = yield* fs.makeTempDirectoryScoped();
  const requests = yield* Queue.unbounded<HttpClientRequest.HttpClientRequest>();
  let respond = Effect.sync(() => Response.json({ version: "1.2.0" }));

  const client = HttpClient.make((request) =>
    Queue.offer(requests, request).pipe(
      Effect.andThen(Effect.suspend(() => respond)),
      Effect.map((response) => HttpClientResponse.fromWeb(request, response)),
    ),
  );

  const sql = yield* SqlClient.SqlClient;

  const install = (at: string) =>
    sql`update effect_sql_migrations set created_at = ${new Date(at)}`;

  const start = (checkForReleases = true) =>
    Layer.build(
      ReleaseCheck.layerWithoutClient.pipe(
        Layer.provide([
          Layer.succeed(HttpClient.HttpClient, client),
          testHubConfig({ dataDirectory, checkForReleases }),
          Layer.succeed(SqlClient.SqlClient, sql),
        ]),
      ),
    ).pipe(Effect.flatMap((context) => ReleaseCheck.pipe(Effect.provide(context))));

  const saved = (text: string) =>
    fs.readFileString(`${dataDirectory}/release-check.json`).pipe(
      Effect.filterOrFail((content) => content.includes(text)),
      Effect.eventually,
    );

  return {
    requests,
    install,
    start,
    saved,
    answer: (next: Effect.Effect<Response>) => {
      respond = next;
    },
  };
});

const setUp = Layer.build(Layer.merge(NodeFileSystem.layer, TestDatabase)).pipe(
  Effect.flatMap((services) => prepare.pipe(Effect.provide(services))),
);

const untilTomorrow = TestClock.testClockWith((clock) =>
  Effect.yieldNow.pipe(
    Effect.repeat({
      until: () => {
        const { timestamp, sleeps } = clock.stateUnsafe();

        return sleeps.some(([wakesAt]) => wakesAt - timestamp === 86_400_000);
      },
    }),
  ),
);

test(
  "a hub that restarts within a day remembers the release without asking again",
  testEffect(() =>
    Effect.gen(function* () {
      const { requests, start, saved, answer } = yield* setUp;

      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* start();
          yield* saved("1.2.0");
        }),
      );
      assert.equal(yield* Queue.size(requests), 1);

      yield* TestClock.adjust("23 hours");
      answer(Effect.sync(() => Response.json({ version: "1.3.0" })));

      const { latest } = yield* start();
      yield* TestClock.adjust("59 minutes");
      assert.equal(yield* SubscriptionRef.get(latest), "1.2.0");
      assert.equal(yield* Queue.size(requests), 1);

      yield* TestClock.adjust("1 minute");
      yield* saved("1.3.0");
      assert.equal(yield* SubscriptionRef.get(latest), "1.3.0");
    }).pipe(Effect.scoped),
  ),
);

test(
  "a failed check keeps the release it knew and waits a day before asking again",
  testEffect(() =>
    Effect.gen(function* () {
      const { requests, start, saved, answer } = yield* setUp;
      const { latest } = yield* start();
      yield* saved("1.2.0");

      yield* Queue.take(requests);
      yield* untilTomorrow;

      answer(Effect.sync(() => new Response("rate limited", { status: 403 })));
      yield* TestClock.adjust("24 hours");
      yield* Queue.take(requests);

      yield* TestClock.adjust("23 hours");
      assert.equal(yield* SubscriptionRef.get(latest), "1.2.0");
      assert.equal(yield* Queue.size(requests), 0);
    }).pipe(Effect.scoped),
  ),
);

test(
  "a hub that restarts before it gets an answer waits a day before asking again",
  testEffect(() =>
    Effect.gen(function* () {
      const { requests, start, answer } = yield* setUp;
      answer(Effect.never);

      yield* Effect.scoped(Effect.andThen(start(), Queue.take(requests)));

      yield* start();
      yield* TestClock.adjust("23 hours");
      assert.equal(yield* Queue.size(requests), 0);
      yield* TestClock.adjust("1 hour");
      yield* Queue.take(requests);
    }).pipe(Effect.scoped),
  ),
);

const Sent = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.String,
    age: Schema.String,
    firstThisWeek: Schema.Boolean,
    firstThisMonth: Schema.Boolean,
  }),
);

const sentBy = ({ body, ...request }: HttpClientRequest.HttpClientRequest) => ({
  method: request.method,
  url: request.url,
  headers: { ...request.headers },
  body:
    body._tag === "Uint8Array"
      ? Schema.decodeSync(Sent, { onExcessProperty: "error" })(new TextDecoder().decode(body.body))
      : null,
});

test(
  "the daily check sends the version, a rough age and whether it's the first this week and month",
  testEffect(() =>
    Effect.gen(function* () {
      const { requests, install, start } = yield* setUp;

      yield* install("1969-12-30T00:00:00Z");
      yield* start().pipe(Effect.withSpan("test"));

      const { headers, ...first } = sentBy(yield* Queue.take(requests));
      const url = "https://fleetfrog.dev/api/releases/latest";

      assert.deepEqual(first, {
        method: "POST",
        url,
        body: {
          version: hubVersion,
          age: "first-week",
          firstThisWeek: true,
          firstThisMonth: true,
        },
      });
      assert.deepEqual(Object.keys(headers).toSorted(), [
        "accept",
        "content-length",
        "content-type",
        "user-agent",
      ]);
      assert.equal(headers["user-agent"], "FleetFrog");

      const following = new Map<string, unknown>();

      for (let day = 2; day <= 33; day += 1) {
        yield* untilTomorrow;
        yield* TestClock.adjust("1 day");
        const { body } = sentBy(yield* Queue.take(requests));
        const date = DateTime.formatIsoDate(yield* DateTime.now);
        following.set(date, [body?.age, body?.firstThisWeek, body?.firstThisMonth]);
      }

      assert.deepEqual(following.get("1970-01-02"), ["first-week", false, false]);
      assert.deepEqual(following.get("1970-01-05"), ["first-week", true, false]);
      assert.deepEqual(following.get("1970-01-06"), ["first-month", false, false]);
      assert.deepEqual(following.get("1970-01-28"), ["first-month", false, false]);
      assert.deepEqual(following.get("1970-01-29"), ["older", false, false]);
      assert.deepEqual(following.get("1970-02-01"), ["older", false, true]);
      assert.deepEqual(following.get("1970-02-02"), ["older", true, false]);
    }).pipe(Effect.scoped),
  ),
);

test(
  "checking by hand sends nothing about the hub and leaves the daily check alone",
  testEffect(() =>
    Effect.gen(function* () {
      const { requests, start, saved, answer } = yield* setUp;
      const { latest, checkNow } = yield* start();
      yield* saved("1.2.0");
      yield* Queue.take(requests);

      yield* untilTomorrow;
      yield* TestClock.adjust("23 hours");
      answer(Effect.sync(() => Response.json({ version: "99.0.0" })));
      assert.deepEqual(yield* checkNow, { newerVersion: "99.0.0" });
      assert.equal(yield* SubscriptionRef.get(latest), "99.0.0");

      assert.deepEqual<unknown>(sentBy(yield* Queue.take(requests)), {
        method: "GET",
        url: "https://fleetfrog.dev/api/releases/latest",
        headers: { accept: "application/json", "user-agent": "FleetFrog" },
        body: null,
      });

      yield* TestClock.adjust("1 hour");
      assert.equal(sentBy(yield* Queue.take(requests)).method, "POST");

      answer(Effect.sync(() => new Response("unavailable", { status: 503 })));
      assert.equal((yield* Effect.flip(checkNow))._tag, "UpdateCheckFailed");
    }).pipe(Effect.scoped),
  ),
);

test(
  "checking by hand works with the daily check turned off",
  testEffect(() =>
    Effect.gen(function* () {
      const { start } = yield* setUp;
      const { checkNow } = yield* start(false);

      assert.deepEqual(yield* checkNow, { newerVersion: null });
    }).pipe(Effect.scoped),
  ),
);

test(
  "a hub told not to check never asks and forgets what it knew",
  testEffect(() =>
    Effect.gen(function* () {
      const { requests, start, saved } = yield* setUp;

      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* start();
          yield* saved("1.2.0");
        }),
      );
      yield* Queue.clear(requests);

      const { latest } = yield* start(false);
      yield* TestClock.adjust("48 hours");
      assert.equal(yield* SubscriptionRef.get(latest), null);
      assert.equal(yield* Queue.size(requests), 0);
    }).pipe(Effect.scoped),
  ),
);
