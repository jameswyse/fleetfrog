import { NodeHttpServer } from "@effect/platform-node";
import { Deferred, Effect, Layer, Stream } from "effect";
import { HttpClient, HttpRouter, HttpServerResponse } from "effect/http";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { CompressedResponses } from "./compressedResponses.ts";

const serve = <E, R>(routes: Layer.Layer<never, E, R>) =>
  Layer.build(
    HttpRouter.serve(Layer.merge(routes, CompressedResponses), { disableLogger: true }).pipe(
      Layer.provideMerge(NodeHttpServer.layerTest),
    ),
  );

const get = (path: string) => HttpClient.get(path, { headers: { "accept-encoding": "br" } });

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

      const response = yield* get("/live").pipe(Effect.provideContext(yield* serve(live)));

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

test(
  "scripts are compressed and sign-in details aren't",
  liveEffect(() =>
    Effect.gen(function* () {
      const body = "a".repeat(4096);

      const encoding = (path: string) =>
        Effect.map(get(path), ({ headers }) => headers["content-encoding"]);

      const encodings = yield* Effect.all([encoding("/app.js"), encoding("/auth/session")]).pipe(
        Effect.provideContext(
          yield* serve(
            Layer.merge(
              HttpRouter.add(
                "GET",
                "/app.js",
                HttpServerResponse.text(body, { contentType: "text/javascript; charset=utf-8" }),
              ),
              HttpRouter.add("GET", "/auth/session", HttpServerResponse.jsonUnsafe({ body })),
            ),
          ),
        ),
      );

      assert.deepEqual(encodings, ["br", undefined]);
    }),
  ),
);
