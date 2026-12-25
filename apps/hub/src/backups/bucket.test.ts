import { randomBytes } from "node:crypto";

import { NodeHttpClient } from "@effect/platform-node";
import { Effect, Fiber, Option, Stream } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { liveEffect, testEffect } from "@fleetfrog/testing/effectTest";

import { findBucket, openBucket, partSizeFor } from "./bucket.ts";
import { BucketFailure } from "./bucketFailure.ts";
import { testStorage, unreliableRoute } from "./testStorage.ts";

const mebibyte = 1024 * 1024;
const contents = randomBytes(40 * mebibyte);

const inChunks = (bytes: Uint8Array) =>
  Stream.fromIterable(
    Array.from({ length: Math.ceil(bytes.byteLength / 65_000) }, (_, index) =>
      bytes.subarray(index * 65_000, (index + 1) * 65_000),
    ),
  );

const upload = {
  key: "garden/plan.tar",
  content: inChunks(contents),
  expectedBytes: contents.byteLength,
  onSent: () => Effect.void,
};

const overHttp = Effect.provide(NodeHttpClient.layerNodeHttp);

const answering =
  (replyTo: (method: string, url: URL) => Response | null) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.updateService(
      effect,
      HttpClient.HttpClient,
      HttpClient.transform((response, request) => {
        const reply = replyTo(request.method, Option.getOrThrow(HttpClientRequest.toUrl(request)));

        return reply === null
          ? response
          : Effect.succeed(HttpClientResponse.fromWeb(request, reply));
      }),
    );

test(
  "a large upload arrives whole, even when the connection drops in the middle of a part",
  liveEffect(() =>
    Effect.gen(function* () {
      const storage = yield* testStorage();
      const route = yield* unreliableRoute(storage.location.endpoint);
      const bucket = openBucket({ ...storage.location, endpoint: route.endpoint });
      const progress: number[] = [];

      const sent = yield* bucket.upload({
        ...upload,
        onSent: (bytes) =>
          Effect.sync(() => {
            progress.push(bytes);

            if (progress.length === 1) {
              route.cutAfter(5 * mebibyte);
            }
          }),
      });

      assert.equal(route.cuts(), 1);
      assert.equal(sent, contents.byteLength);
      assert.deepEqual(progress, [16 * mebibyte, 32 * mebibyte, 40 * mebibyte]);
      assert(contents.equals((yield* storage.read(upload.key)) ?? new Uint8Array()));
    }).pipe(overHttp),
  ),
);

test(
  "a finished upload stays when the storage has trouble answering about it",
  liveEffect(() =>
    Effect.gen(function* () {
      const storage = yield* testStorage();

      const troubles = [
        new Response("<Error><Code>InternalError</Code></Error>"),
        new Response("<Error><Code>SlowDown</Code></Error>", { status: 503 }),
      ];

      const missing = [new Response("", { status: 503 })];

      const sent = yield* openBucket(storage.location)
        .upload(upload)
        .pipe(
          answering((method, { searchParams }) =>
            method === "HEAD"
              ? (missing.pop() ?? null)
              : method === "POST" && searchParams.has("uploadId")
                ? (troubles.pop() ?? null)
                : null,
          ),
        );

      assert.deepEqual([troubles, missing], [[], []]);
      assert.equal(sent, contents.byteLength);
      assert(contents.equals((yield* storage.read(upload.key)) ?? new Uint8Array()));
    }).pipe(overHttp),
  ),
);

test(
  "a completed backup with the wrong size is rejected and removed",
  liveEffect(() =>
    Effect.gen(function* () {
      const { location, keys } = yield* testStorage();
      const content = Stream.make(new Uint8Array([1, 2, 3]));

      const failure = yield* openBucket(location)
        .upload({ ...upload, content, expectedBytes: 3 })
        .pipe(
          answering((method) =>
            method === "HEAD" ? new Response("", { headers: { "content-length": "2" } }) : null,
          ),
          Effect.flip,
        );

      assert(failure instanceof BucketFailure);
      assert.match(failure.message, /wrong size/);
      assert.deepEqual(yield* keys, []);
    }).pipe(overHttp),
  ),
);

test(
  "a bucket that can't show what it holds is refused before any backup",
  liveEffect(() =>
    Effect.gen(function* () {
      const { location, keys } = yield* testStorage();

      const failure = yield* findBucket(location, "check").pipe(
        answering((method) => (method === "HEAD" ? new Response("", { status: 403 }) : null)),
        Effect.flip,
      );

      assert.match(failure.message, /denied access to .*the key can read/);

      const unmeasured = yield* findBucket(location, "check").pipe(
        answering((method) => (method === "HEAD" ? new Response("") : null)),
        Effect.flip,
      );

      assert.match(unmeasured.message, /didn't report the size/);
      assert.deepEqual(yield* keys, []);
    }).pipe(overHttp),
  ),
);

test(
  "contents that fail part way never appear in the bucket",
  liveEffect(() =>
    Effect.gen(function* () {
      const storage = yield* testStorage();
      const bucket = openBucket(storage.location);

      const failure = yield* bucket
        .upload({ ...upload, content: Stream.concat(upload.content, Stream.fail("flooded")) })
        .pipe(Effect.flip);

      assert.equal(failure, "flooded");
      assert.deepEqual(yield* storage.keys, []);
      assert.equal(yield* storage.unfinishedUploads, 1);

      yield* bucket.abandonUploads("garden/pla");
      assert.equal(yield* storage.unfinishedUploads, 1);
      yield* bucket.abandonUploads(upload.key);
      assert.equal(yield* storage.unfinishedUploads, 0);
    }).pipe(overHttp),
  ),
);

test(
  "a folder with more files than the storage lists at once is listed whole",
  liveEffect(() =>
    Effect.gen(function* () {
      const { location, addEmptyFiles } = yield* testStorage();
      yield* addEmptyFiles("garden", 1500);
      yield* addEmptyFiles("meadow", 1);

      const listed = yield* openBucket(location).list("garden/");
      assert.equal(new Set(listed).size, 1500);
      assert(listed.every((key) => key.startsWith("garden/")));
    }).pipe(overHttp),
  ),
);

test(
  "a full bucket refuses the upload",
  liveEffect(() =>
    Effect.gen(function* () {
      const { location, keys } = yield* testStorage({ space: "24m" });
      const failure = yield* openBucket(location).upload(upload).pipe(Effect.flip);
      assert(failure instanceof BucketFailure);
      assert.equal(failure.message, `There's no space left for the backup in ${location.bucket}.`);
      assert.deepEqual(yield* keys, []);
    }).pipe(overHttp),
  ),
);

test(
  "checking a bucket says what is wrong with it and leaves nothing behind",
  liveEffect(() =>
    Effect.gen(function* () {
      const { location, keys } = yield* testStorage();
      assert.equal(yield* findBucket(location, "check"), "path");
      assert.deepEqual(yield* keys, []);

      const { host } = new URL(location.endpoint);

      const problem = (changes: Partial<typeof location>) =>
        findBucket({ ...location, ...changes }, "check").pipe(
          Effect.flip,
          Effect.map(({ message }) => message),
        );

      assert.equal(
        yield* problem({ accessKeyId: "stranger" }),
        `${host} doesn't know this access key ID.`,
      );
      assert.equal(
        yield* problem({ secretAccessKey: "guess" }),
        "The secret access key doesn't match the access key ID.",
      );
      assert.equal(
        yield* problem({ bucket: "meadow" }),
        `There's no bucket named meadow at ${host}.`,
      );
      assert.equal(
        yield* problem({ endpoint: "http://127.0.0.1:1" }),
        "Nothing answered at 127.0.0.1:1. Check the endpoint and its port.",
      );
      assert.equal(
        yield* problem({ endpoint: location.endpoint.replace("http:", "https:") }),
        `The hub couldn't start a secure connection to ${host}. If it doesn't use HTTPS, start the endpoint with http://.`,
      );
    }).pipe(overHttp),
  ),
);

test("a backup of any size fits in the 10,000 parts that S3 allows", () => {
  const terabyte = 1e12;

  for (const bytes of [0, 3e9, 2 * terabyte]) {
    const size = partSizeFor(bytes);
    assert(bytes / size <= 10_000 && size >= 5 * mebibyte);
  }
});

test(
  "a download fails after a minute when the storage never answers",
  testEffect(() =>
    Effect.gen(function* () {
      const bucket = openBucket({
        endpoint: "https://s3.example.test",
        region: "us-east-1",
        bucket: "orchard",
        accessKeyId: "gardener",
        secretAccessKey: "gardener-secret",
        addressing: "path",
      });

      const downloading = yield* bucket
        .download("garden/plan.tar")
        .pipe(Effect.flip, Effect.forkChild({ startImmediately: true }));

      yield* TestClock.adjust("1 minute");
      assert.match(yield* Fiber.join(downloading), { _tag: "BucketFailure", passing: true });
    }).pipe(
      Effect.provideService(
        HttpClient.HttpClient,
        HttpClient.make(() => Effect.never),
      ),
    ),
  ),
);
