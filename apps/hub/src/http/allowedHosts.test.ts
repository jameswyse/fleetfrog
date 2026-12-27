import { createServer, request } from "node:http";

import { NodeHttpServer } from "@effect/platform-node";
import { Context, Effect, Layer } from "effect";
import { HttpRouter, HttpServer, HttpServerResponse } from "effect/http";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { testHubConfig } from "../testHubConfig.ts";
import { AllowedHosts } from "./allowedHosts.ts";

const statuses = Effect.fnUntraced(function* (
  allowedHosts: ReadonlyArray<string> | null,
  hosts: ReadonlyArray<string>,
  upgrade: Record<string, string> = {},
) {
  const page = HttpRouter.add("GET", "/page", HttpServerResponse.text("hello"));

  const context = yield* Layer.build(
    HttpRouter.serve(Layer.merge(page, AllowedHosts), { disableLogger: true }).pipe(
      Layer.provideMerge(NodeHttpServer.layer(createServer, { port: 0, host: "127.0.0.1" })),
      Layer.provide(testHubConfig({ allowedHosts })),
    ),
  );

  const { address } = Context.get(context, HttpServer.HttpServer);

  assert(address._tag !== "UnixPathAddress");

  const { port } = address;

  return yield* Effect.forEach(hosts, (host) =>
    Effect.callback<number | undefined>((resume) => {
      request(
        { port, host: "127.0.0.1", path: "/page", headers: { host, ...upgrade } },
        (response) => {
          response.resume();
          resume(Effect.succeed(response.statusCode));
        },
      ).end();
    }),
  );
}, Effect.scoped);

test(
  "a hub with allowed hosts answers to those, localhost and IP addresses only",
  testEffect(() =>
    Effect.gen(function* () {
      assert.deepEqual(
        yield* statuses(
          ["fleetfrog.example.com"],
          [
            "fleetfrog.example.com",
            "FleetFrog.example.com:7420",
            "localhost:7420",
            "192.0.2.10:7420",
            "[2001:db8::1]:7420",
            "other.example.com:7420",
            "fleetfrog.example.com.other.example.com",
            "192.0.2.10.example.com",
          ],
        ),
        [200, 200, 200, 200, 200, 421, 421, 421],
      );

      assert.deepEqual(
        yield* statuses(["fleetfrog.example.com"], ["other.example.com"], {
          connection: "Upgrade",
          upgrade: "websocket",
          "sec-websocket-version": "13",
          "sec-websocket-key": "AAAAAAAAAAAAAAAAAAAAAA==",
        }),
        [421],
      );
    }),
  ),
);

test(
  "a hub without allowed hosts answers to any name",
  testEffect(() =>
    Effect.gen(function* () {
      assert.deepEqual(yield* statuses(null, ["other.example.com"]), [200]);
    }),
  ),
);
