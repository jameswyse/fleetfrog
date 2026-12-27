import { createServer, request } from "node:http";
import path from "node:path";
import { json } from "node:stream/consumers";

import { NodeFileSystem, NodeHttpServer } from "@effect/platform-node";
import { Context, Effect, FileSystem, Layer, Option } from "effect";
import { HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http";
import { assert, describe, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { testHubConfig } from "../testHubConfig.ts";
import { listenOnServeSocket } from "./serveSocket.ts";
import { VisitorAddress } from "./visitorAddress.ts";

const probe = HttpRouter.add(
  "GET",
  "/probe",
  Effect.gen(function* () {
    const incoming = yield* HttpServerRequest.HttpServerRequest;
    const address = yield* VisitorAddress.use((visitor) => visitor.find(incoming));

    return yield* HttpServerResponse.json(Option.getOrNull(address));
  }),
);

const startHub = Effect.fnUntraced(function* (trustedProxies: ReadonlyArray<string> | null) {
  const fs = yield* FileSystem.FileSystem;
  const folder = yield* fs.makeTempDirectoryScoped({ prefix: "fleetfrog-visitor-" });
  const socketPath = path.join(folder, "dashboard.sock");
  const server = createServer();

  const context = yield* Layer.build(
    Layer.effectDiscard(listenOnServeSocket(server, socketPath)).pipe(
      Layer.provideMerge(HttpRouter.serve(probe)),
      Layer.provideMerge(NodeHttpServer.layer(() => server, { port: 0, host: "127.0.0.1" })),
      Layer.provide(VisitorAddress.layer),
      Layer.provide(testHubConfig({ trustedProxies })),
    ),
  );

  const { address } = Context.get(context, HttpServer.HttpServer);

  assert(address._tag !== "UnixPathAddress");

  const ask = (target: { port: number; host: string } | { socketPath: string }, sent?: string) =>
    Effect.callback<unknown>((resume) => {
      request(
        {
          ...target,
          path: "/probe",
          headers: sent === undefined ? {} : { "x-forwarded-for": sent },
        },
        (response) => void json(response).then((body) => resume(Effect.succeed(body))),
      ).end();
    });

  return {
    overNetwork: (sent?: string) => ask({ port: address.port, host: "127.0.0.1" }, sent),
    throughServe: (sent: string) => ask({ socketPath }, sent),
  };
});

const cases: ReadonlyArray<{
  readonly name: string;
  readonly proxies: ReadonlyArray<string> | null;
  readonly sent: string | undefined;
  readonly found: string;
}> = [
  { name: "without a proxy", proxies: null, sent: undefined, found: "127.0.0.1" },
  {
    name: "from the nearest proxy when none are named",
    proxies: null,
    sent: "198.51.100.9, 203.0.113.7",
    found: "203.0.113.7",
  },
  { name: "from a named proxy", proxies: ["127.0.0.1"], sent: "203.0.113.7", found: "203.0.113.7" },
  {
    name: "past a chain of named proxies",
    proxies: ["127.0.0.0/8", "10.0.0.0/24", "2001:db8::/32"],
    sent: "198.51.100.9, 203.0.113.7, 2001:db8::5, 10.0.0.4",
    found: "203.0.113.7",
  },
  {
    name: "as the sender's own when it isn't a named proxy",
    proxies: ["192.0.2.10"],
    sent: "203.0.113.7",
    found: "127.0.0.1",
  },
];

describe("a visitor's address is found", () => {
  for (const { name, proxies, sent, found } of cases) {
    test(
      name,
      testEffect(() =>
        Effect.gen(function* () {
          const hub = yield* startHub(proxies);

          assert.equal(yield* hub.overNetwork(sent), found);
        }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
      ),
    );
  }

  test(
    "from Tailscale Serve even when other proxies are named",
    testEffect(() =>
      Effect.gen(function* () {
        const hub = yield* startHub(["192.0.2.10"]);

        assert.equal(yield* hub.throughServe("100.64.0.7"), "100.64.0.7");
      }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
    ),
  );
});
