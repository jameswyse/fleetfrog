import { NodeFileSystem } from "@effect/platform-node";
import { Effect, FileSystem, Layer, Queue, SubscriptionRef } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { testHubConfig } from "../testHubConfig.ts";
import { ReleaseCheck } from "./releaseCheck.ts";

import type { HttpClientRequest } from "effect/http";

const setUp = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const dataDirectory = yield* fs.makeTempDirectoryScoped();
  const requests = yield* Queue.unbounded<HttpClientRequest.HttpClientRequest>();
  let respond = Effect.sync(() => Response.json({ tag_name: "v1.2.0" }));

  const client = HttpClient.make((request) =>
    Queue.offer(requests, request).pipe(
      Effect.andThen(Effect.suspend(() => respond)),
      Effect.map((response) => HttpClientResponse.fromWeb(request, response)),
    ),
  );

  const start = (checkForReleases = true) =>
    Layer.build(
      ReleaseCheck.layerWithoutClient.pipe(
        Layer.provide([
          Layer.succeed(HttpClient.HttpClient, client),
          testHubConfig({ dataDirectory, checkForReleases }),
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
    start,
    saved,
    answer: (next: Effect.Effect<Response>) => {
      respond = next;
    },
  };
}).pipe(Effect.provide(NodeFileSystem.layer));

test(
  "a hub that restarts within a day remembers the release without asking GitHub again",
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
      answer(Effect.sync(() => Response.json({ tag_name: "v1.3.0" })));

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
      yield* TestClock.testClockWith((clock) =>
        Effect.yieldNow.pipe(Effect.repeat({ until: () => clock.stateUnsafe().sleeps.length > 0 })),
      );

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
  "a hub that restarts before GitHub answers waits a day before asking again",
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

test(
  "the request tells GitHub nothing about the hub",
  testEffect(() =>
    Effect.gen(function* () {
      const { requests, start } = yield* setUp;
      yield* start().pipe(Effect.withSpan("test"));
      const { url, headers } = yield* Queue.take(requests);

      assert.equal(url, "https://api.github.com/repos/jameswyse/fleetfrog/releases/latest");
      assert.deepEqual<unknown>(
        { ...headers },
        { accept: "application/json", "user-agent": "FleetFrog" },
      );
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
