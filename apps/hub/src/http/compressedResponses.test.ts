import { NodeHttpServer } from "@effect/platform-node";
import { Deferred, Effect, Layer, Stream } from "effect";
import { HttpClient, HttpRouter, HttpServerResponse } from "effect/http";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { CompressedResponses } from "./compressedResponses.ts";

test(
  "each line of a compressed live response arrives before the next is written",
  liveEffect(() =>
    Effect.gen(function* () {
      const received = yield* Deferred.make<void>();

      const lines = Stream.make("one\n").pipe(
        Stream.concat(Stream.fromEffect(Effect.as(Deferred.await(received), "two\n"))),
        Stream.encodeText,
      );

      const live = HttpRouter.add(
        "GET",
        "/live",
        HttpServerResponse.stream(lines, { contentType: "application/x-ndjson" }),
      );

      const context = yield* Layer.build(
        HttpRouter.serve(Layer.merge(live, CompressedResponses), { disableLogger: true }).pipe(
          Layer.provideMerge(NodeHttpServer.layerTest),
        ),
      );

      const response = yield* HttpClient.get("/live", {
        headers: { "accept-encoding": "br" },
      }).pipe(Effect.provideContext(context));

      assert.equal(response.headers["content-encoding"], "br");

      const text = yield* response.stream.pipe(
        Stream.decodeText,
        Stream.splitLines,
        Stream.tap(() => Deferred.succeed(received, undefined)),
        Stream.runCollect,
        Effect.timeout("2 seconds"),
      );

      assert.deepEqual([...text], ["one", "two"]);
    }),
  ),
);
