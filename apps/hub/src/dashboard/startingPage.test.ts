import { once } from "node:events";
import { connect, createServer } from "node:net";

import { Context, Effect, Exit, Layer, Scope } from "effect";
import { HttpServer } from "effect/http";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { testHubConfig } from "../testHubConfig.ts";
import { StartingPage } from "./startingPage.ts";

const host = "127.0.0.1";

test(
  "the starting page answers until the dashboard needs its port, even with a browser connected",
  liveEffect(() =>
    Effect.gen(function* () {
      const scope = yield* Scope.fork(yield* Effect.scope);

      const page = yield* Layer.buildWithScope(
        StartingPage.pipe(Layer.provide(testHubConfig())),
        scope,
      );

      const { address } = Context.get(page, HttpServer.HttpServer);
      assert(address._tag !== "UnixPathAddress");
      const response = yield* Effect.promise(() => fetch(`http://${host}:${address.port}/usage`));
      assert.equal(response.status, 503);
      assert.match(yield* Effect.promise(() => response.text()), /FleetFrog is starting/);

      const browser = connect(address.port, host);
      yield* Effect.addFinalizer(() => Effect.sync(() => browser.destroy()));
      yield* Effect.promise(() => once(browser, "connect"));
      yield* Scope.close(scope, Exit.void);
      const dashboard = createServer().listen(address.port, host);
      yield* Effect.addFinalizer(() => Effect.sync(() => dashboard.close()));
      yield* Effect.promise(() => once(dashboard, "listening"));
    }),
  ),
);
