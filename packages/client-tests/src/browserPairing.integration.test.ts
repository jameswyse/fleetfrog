import path from "node:path";

import { NodeHttpServer, NodeServices } from "@effect/platform-node";
import { Context, Effect, FileSystem, Layer, Stream } from "effect";
import { HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http";
import { assert, test } from "ubqtest";

import { browserPairingPath } from "@fleetfrog/protocol/pairing/browserPairing";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { cliProcess } from "./testCli.ts";

const supported = Effect.succeed(HttpServerResponse.jsonUnsafe({ version: 1 }));

const page = (title: string) =>
  Effect.map(HttpServerRequest.HttpServerRequest, ({ headers }) =>
    headers.accept?.includes("text/html")
      ? HttpServerResponse.html(`<title>${title}</title>`)
      : HttpServerResponse.empty({ status: 404 }),
  );

const serveHub = Effect.fnUntraced(function* (
  support: Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    never,
    HttpServerRequest.HttpServerRequest
  >,
  exchange = HttpServerResponse.empty({ status: 400 }),
) {
  const context = yield* Layer.build(
    HttpRouter.serve(
      Layer.mergeAll(
        HttpRouter.add("GET", browserPairingPath, support),
        HttpRouter.add("POST", browserPairingPath, Effect.succeed(exchange)),
      ),
      { disableLogger: true },
    ).pipe(Layer.provideMerge(NodeHttpServer.layerTest)),
  );

  return HttpServer.formatAddress(Context.get(context, HttpServer.HttpServer).address);
});

const pair = Effect.fnUntraced(function* (hub: string, env: Record<string, string> = {}) {
  const fs = yield* FileSystem.FileSystem;
  const folder = yield* fs.makeTempDirectoryScoped();

  for (const program of ["open", "xdg-open"]) {
    yield* fs.symlink("/usr/bin/true", path.join(folder, program));
  }

  const child = yield* cliProcess(["agent", "pair", hub], {
    extendEnv: false,
    env: {
      HOME: folder,
      PATH: folder,
      DISPLAY: ":0",
      FLEETFROG_INSTANCE: "pairing-test",
      FLEETFROG_CONFIG_DIR: folder,
      ...env,
    },
  });

  const lines = child.stderr.pipe(Stream.decodeText(), Stream.splitLines);

  return { child, folder, lines };
});

const failure = Effect.fnUntraced(function* (hub: string, env?: Record<string, string>) {
  const { child, lines } = yield* pair(hub, env);
  const errors = yield* lines.pipe(Stream.mkString);

  assert(Number(yield* child.exitCode) !== 0);

  return errors;
});

test(
  "pairing by address points to a pairing string when the hub or this machine can't do it",
  liveEffect(() =>
    Effect.gen(function* () {
      const older = yield* serveHub(page("FleetFrog"));
      const other = yield* serveHub(page("Router"));
      const current = yield* serveHub(supported);

      const proxied = yield* serveHub(
        Effect.succeed(
          HttpServerResponse.redirect("https://login.example.com/start?token=private"),
        ),
      );

      assert.match(yield* failure(older), /too old.*create a pairing code/u);
      assert.match(yield* failure(other), /no FleetFrog hub/u);
      assert.match(yield* failure(proxied), /redirects to https:\/\/login\.example\.com\. /u);
      assert.match(
        yield* failure(current, { SSH_CONNECTION: "192.0.2.1 22 192.0.2.2 22" }),
        /no browser here.*create a pairing code/u,
      );
      assert.match(yield* failure("https://user:private@hub.example"), /Give the address/u);
      assert.match(
        yield* failure("http://hub.example"),
        /isn't encrypted.*https address.*pairing code.*--insecure/u,
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

for (const { name, change, status, expected } of [
  { name: "declined", change: { error: "access_denied" }, status: 204, expected: /declined/u },
  {
    name: "guessed",
    change: { code: "c".repeat(43) },
    status: 204,
    expected: /didn't accept the approval/u,
  },
]) {
  test(
    `a ${name} approval pairs nothing, and answers for another request or hub are ignored`,
    liveEffect(() =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const hub = yield* serveHub(supported);
        const { child, folder, lines } = yield* pair(hub);

        const errors = yield* lines.pipe(
          Stream.tap(
            Effect.fnUntraced(function* (line) {
              if (!line.startsWith(hub)) {
                return;
              }

              const link = new URL(line);
              const { port, state = "" } = Object.fromEntries(link.searchParams);
              assert.equal(link.pathname, "/fleet/connect");
              assert.equal(link.searchParams.get("hub"), hub);
              assert(!link.searchParams.has("verifier"));
              assert(!link.searchParams.has("platform"));

              const answer = (search: Record<string, string>) =>
                Effect.promise(async () => {
                  const query = new URLSearchParams({ state, iss: hub, ...change, ...search });

                  return (
                    await fetch(`http://127.0.0.1:${port}/fleetfrog/callback?${String(query)}`)
                  ).status;
                });

              assert.equal(yield* answer({ state: "s".repeat(43) }), 400);
              assert.equal(yield* answer({ iss: "https://other.example" }), 400);
              assert.equal(yield* answer({}), status);
            }),
          ),
          Stream.mkString,
        );

        assert(Number(yield* child.exitCode) !== 0);
        assert.match(errors, expected);
        assert.match(errors, /No browser here\?.*create a pairing code/u);
        assert(!(yield* fs.exists(path.join(folder, "agent.json"))));
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  );
}
