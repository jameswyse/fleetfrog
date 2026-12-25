import { createServer } from "node:http";

import { ByteSize, Context, Duration, Effect, Layer, Option } from "effect";
import { HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http";
import { assert, describe, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { bodyLimit } from "./bodyLimit.ts";
import { nodeServer } from "./nodeServer.ts";
import { inlineScriptHashes, securityHeaders } from "./securityHeaders.ts";

const scriptHash = "'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU='";

const routes = Layer.mergeAll(
  HttpRouter.add("GET", "/page", HttpServerResponse.text("hello")),
  HttpRouter.add(
    "GET",
    "/picture",
    HttpServerResponse.text("png", { headers: { "content-security-policy": "sandbox" } }),
  ),
  HttpRouter.add(
    "POST",
    "/echo",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const body = yield* request.text.pipe(Effect.option);

      return Option.match(body, {
        onNone: () => HttpServerResponse.text("Too large.", { status: 413 }),
        onSome: (text) => HttpServerResponse.text(text),
      });
    }),
  ),
  securityHeaders({ scriptHashes: [scriptHash] }),
  bodyLimit(ByteSize.bytes(16)),
);

const served = Effect.gen(function* () {
  const context = yield* Layer.build(
    HttpRouter.serve(routes, { disableLogger: true }).pipe(
      Layer.provideMerge(
        nodeServer(createServer(), {
          port: 0,
          shutdownGrace: Duration.zero,
          websocket: { maxPayload: 1024 },
        }),
      ),
    ),
  );

  const { address } = Context.get(context, HttpServer.HttpServer);

  return `http://localhost:${address._tag === "UnixPathAddress" ? 0 : address.port}`;
});

describe("securityHeaders", () => {
  test(
    "keeps the dashboard to its own origin and out of frames",
    liveEffect(() =>
      Effect.gen(function* () {
        const origin = yield* served;
        const response = yield* Effect.promise(() => fetch(`${origin}/page`));
        const policy = response.headers.get("content-security-policy") ?? "";

        assert.contains(policy, "default-src 'self'");
        assert.contains(policy, `script-src 'self' ${scriptHash}`);
        assert.contains(policy, "style-src 'self'; style-src-attr 'unsafe-inline';");
        assert.contains(policy, `connect-src 'self' ws://${new URL(origin).host} wss://`);
        assert.contains(policy, `frame-src ${origin}/library-pages/;`);
        assert.contains(policy, "frame-ancestors 'none'");
        assert.equal(response.headers.get("x-frame-options"), "DENY");
        assert.equal(response.headers.get("x-content-type-options"), "nosniff");
        assert.equal(response.headers.get("referrer-policy"), "same-origin");
      }).pipe(Effect.scoped),
    ),
  );

  test(
    "leaves a response's own policy alone",
    liveEffect(() =>
      Effect.gen(function* () {
        const origin = yield* served;
        const response = yield* Effect.promise(() => fetch(`${origin}/picture`));

        assert.equal(response.headers.get("content-security-policy"), "sandbox");
        assert.equal(response.headers.get("x-frame-options"), "DENY");
      }).pipe(Effect.scoped),
    ),
  );
});

describe("bodyLimit", () => {
  test(
    "reads a body within the limit and cuts off one past it",
    liveEffect(() =>
      Effect.gen(function* () {
        const origin = yield* served;

        const post = (body: string) => fetch(`${origin}/echo`, { method: "POST", body });
        const small = yield* Effect.promise(() => post("x".repeat(16)));

        const refused = yield* Effect.promise(() =>
          post("x".repeat(17)).then(
            ({ status }) => status === 413,
            () => true,
          ),
        );

        assert.equal(yield* Effect.promise(() => small.text()), "x".repeat(16));
        assert.equal(refused, true);
      }).pipe(Effect.scoped),
    ),
  );
});

describe("inlineScriptHashes", () => {
  test("hashes each inline script and skips ones loaded from a file", () => {
    const html = `<script></script><script type="module" src="/a.js"></script><script>
  x()
</script >`;

    assert.deepEqual(inlineScriptHashes(html), [
      scriptHash,
      "'sha256-U+xbgVKp3q7OBI9O/odm2n7BIVYA/A2BRaUzCPzBKmY='",
    ]);
  });
});
