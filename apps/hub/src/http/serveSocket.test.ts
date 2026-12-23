import { execFileSync } from "node:child_process";
import { createServer, request } from "node:http";
import path from "node:path";

import { NodeFileSystem, NodeHttpServer } from "@effect/platform-node";
import { Context, Effect, FileSystem, Layer, Option, PlatformError } from "effect";
import { HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http";
import { assert, describe, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import {
  clientAddress,
  decodeHeaderWords,
  listenOnServeSocket,
  requestHost,
  tailscaleIdentity,
} from "./serveSocket.ts";

const probe = HttpRouter.add(
  "GET",
  "/probe",
  Effect.gen(function* () {
    const incoming = yield* HttpServerRequest.HttpServerRequest;

    return yield* HttpServerResponse.json({
      identity: Option.getOrNull(tailscaleIdentity(incoming)),
      host: Option.getOrNull(requestHost(incoming)),
      address: Option.getOrNull(clientAddress(incoming)),
    });
  }),
);

const serveHeaders = {
  "tailscale-user-login": "ada@example.com",
  "tailscale-user-name": "Ada",
  "x-forwarded-host": "fleetfrog.tail1234.ts.net",
  "x-forwarded-for": "100.64.0.7",
};

function get(
  target: { readonly port: number } | { readonly socketPath: string },
  headers: Readonly<Record<string, string>> = serveHeaders,
) {
  return Effect.callback<unknown>((resume) => {
    request({ ...target, path: "/probe", headers }, (response) => {
      let body = "";

      response.on("data", (chunk: Buffer) => (body += chunk.toString()));
      response.on("end", () => resume(Effect.succeed(JSON.parse(body))));
    }).end();
  });
}

const socketPathInTempFolder = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const folder = yield* fs.makeTempDirectoryScoped({ prefix: "fleetfrog-serve-" });

  return path.join(folder, "dashboard.sock");
});

test(
  "a visitor's address is the one the nearest proxy saw",
  testEffect(() =>
    Effect.gen(function* () {
      const context = yield* Layer.build(
        HttpRouter.serve(probe).pipe(
          Layer.provideMerge(NodeHttpServer.layer(createServer, { port: 0, host: "127.0.0.1" })),
        ),
      );

      const { address } = Context.get(context, HttpServer.HttpServer);
      const port = address._tag === "UnixPathAddress" ? 0 : address.port;

      assert.match(yield* get({ port }, {}), { address: "127.0.0.1" });
      assert.match(yield* get({ port }, { "x-forwarded-for": "198.51.100.9, 203.0.113.7" }), {
        address: "203.0.113.7",
      });
    }).pipe(Effect.scoped),
  ),
);

describe("the dashboard socket", () => {
  test(
    "trusts Serve's headers only on connections through the socket",
    testEffect(() =>
      Effect.gen(function* () {
        const socketPath = yield* socketPathInTempFolder;
        const server = createServer();

        const context = yield* Layer.build(
          Layer.effectDiscard(listenOnServeSocket(server, socketPath)).pipe(
            Layer.provideMerge(HttpRouter.serve(probe)),
            Layer.provideMerge(NodeHttpServer.layer(() => server, { port: 0, host: "127.0.0.1" })),
          ),
        );

        const { address } = Context.get(context, HttpServer.HttpServer);
        const port = address._tag === "UnixPathAddress" ? 0 : address.port;

        assert.match(yield* get({ port }), { identity: null, host: `localhost:${port}` });
        assert.deepEqual(yield* get({ socketPath }), {
          identity: { login: "ada@example.com", name: "Ada" },
          host: "fleetfrog.tail1234.ts.net",
          address: "100.64.0.7",
        });
      }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
    ),
  );
});

function leaveStaleSocket(socketPath: string) {
  execFileSync(process.execPath, [
    "-e",
    `require("node:net").createServer().listen(${JSON.stringify(socketPath)}, () => process.exit())`,
  ]);
}

const staleSocket = socketPathInTempFolder.pipe(
  Effect.tap((socketPath) => Effect.sync(() => leaveStaleSocket(socketPath))),
);

const refusingRemoval = Layer.effect(FileSystem.FileSystem)(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;

    return {
      ...fs,
      remove: (pathOrDescriptor: string) =>
        Effect.fail(
          PlatformError.systemError({
            _tag: "PermissionDenied",
            module: "FileSystem",
            method: "remove",
            pathOrDescriptor,
          }),
        ),
    };
  }),
).pipe(Layer.provide(NodeFileSystem.layer));

describe("a socket left by an earlier run", () => {
  test(
    "is replaced",
    testEffect(() =>
      Effect.gen(function* () {
        const socketPath = yield* staleSocket;
        const server = createServer();

        yield* Layer.build(
          Layer.effectDiscard(listenOnServeSocket(server, socketPath)).pipe(
            Layer.provideMerge(HttpRouter.serve(probe)),
            Layer.provideMerge(NodeHttpServer.layer(() => server, { port: 0, host: "127.0.0.1" })),
          ),
        );

        assert.match(yield* get({ socketPath }), { host: "fleetfrog.tail1234.ts.net" });
      }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
    ),
  );

  test(
    "fails startup naming the socket when it can't be removed",
    testEffect(() =>
      Effect.gen(function* () {
        const socketPath = yield* staleSocket;

        const error = yield* listenOnServeSocket(createServer(), socketPath).pipe(
          Effect.provide(refusingRemoval),
          Effect.flip,
        );

        assert.match(error, {
          _tag: "ServeSocketError",
          path: socketPath,
          cause: { reason: { _tag: "PermissionDenied", method: "remove" } },
        });
      }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
    ),
  );
});

describe("decodeHeaderWords", () => {
  test("leaves plain values as they are", () => {
    assert.equal(decodeHeaderWords("Ada Lovelace"), "Ada Lovelace");
  });

  test("decodes the words Tailscale uses for names outside ASCII", () => {
    assert.equal(decodeHeaderWords("=?utf-8?q?Zo=C3=AB_M=C3=BCller?="), "Zoë Müller");
    assert.equal(
      decodeHeaderWords("=?utf-8?q?Zo=C3=AB?= =?utf-8?q?_M=C3=BCller=5F?="),
      "Zoë Müller_",
    );
    assert.equal(decodeHeaderWords("=?utf-8?q?Zo=C3=AB?= Smith"), "Zoë Smith");
  });
});
