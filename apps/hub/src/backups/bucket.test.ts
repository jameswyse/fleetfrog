import { randomBytes } from "node:crypto";

import { NodeHttpClient } from "@effect/platform-node";
import { Effect, Stream } from "effect";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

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
