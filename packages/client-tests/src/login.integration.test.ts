import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { hostname } from "node:os";
import path from "node:path";
import { text } from "node:stream/consumers";

import { NodeServices } from "@effect/platform-node";
import { Effect, FileSystem, Predicate, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { installationWithMachine } from "@fleetfrog/hub/testInstallation";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { cliPath } from "./testCli.ts";

const start = Effect.fnUntraced(function* (env: NodeJS.ProcessEnv, args: string[]) {
  const child = yield* Effect.acquireRelease(
    Effect.sync(() => spawn(cliPath, args, { env })),
    (running) =>
      Effect.sync(() => {
        if (running.exitCode === null) {
          running.kill();
        }
      }),
  );

  const done = Promise.all([
    once(child, "exit"),
    text(child.stdout),
    args[0] === "login" ? "" : text(child.stderr),
  ]);

  const finish = Effect.promise(async () => {
    const [, output, errors] = await done;

    return { success: child.exitCode === 0, output, errors };
  });

  return { child, finish };
});

for (const manual of [true, false]) {
  test(
    `login ${manual ? "with a code" : "through the browser"} grants client access without pairing, and logout revokes it`,
    liveEffect(() =>
      Effect.gen(function* () {
        const { url, signIn, rpc, machineId, database } = yield* installationWithMachine;
        const owner = yield* signIn("owner");
        const fs = yield* FileSystem.FileSystem;
        const folder = yield* fs.makeTempDirectoryScoped();

        const env = {
          HOME: folder,
          FLEETFROG_INSTANCE: "signin-test",
          FLEETFROG_CONFIG_DIR: folder,
          PATH: folder,
        };

        const open = path.join(folder, process.platform === "darwin" ? "open" : "xdg-open");
        yield* fs.symlink("/usr/bin/true", open);

        const run = Effect.fnUntraced(function* (...args: string[]) {
          const { finish } = yield* start(env, args);

          return yield* finish;
        });

        const { child, finish } = yield* start(env, [
          "login",
          url,
          ...(manual ? ["--no-browser"] : []),
        ]);

        const link = yield* Effect.promise(async () => {
          let output = "";

          for await (const chunk of child.stderr) {
            output += String(chunk);
            const match = output.match(/https?:\/\/[^\s]+\n/u);

            if (match) {
              return new URL(match[0].trim());
            }
          }

          throw new Error("Missing approval URL");
        });

        assert.equal(link.origin, url);
        assert.equal(link.pathname, "/oauth/authorize");
        assert(!(yield* run("login", url, "--no-browser")).success);
        const request = Object.fromEntries(link.searchParams);
        const review = yield* rpc(owner, { _tag: "ReviewSignIn", ...request });
        const host = hostname().replace(/\.local$/u, "");
        assert.match(review.value, {
          _tag: "Ready",
          name: host ? `FleetFrog CLI on ${host}`.slice(0, 100) : "FleetFrog CLI",
        });

        const { value } = yield* rpc(owner, {
          _tag: "ApproveSignIn",
          request,
          access: "read",
          historyRead: false,
        });

        const approved = yield* Schema.decodeUnknownEffect(
          Schema.Struct({ redirect: Schema.String }),
        )(value);

        const redirect = new URL(approved.redirect);
        assert.equal(redirect.hostname, "127.0.0.1");

        if (manual) {
          assert.equal(redirect.pathname, "/fleetfrog/enter-code");
          const code = redirect.searchParams.get("code");
          assert(code);
          child.stdin.end(code + "\n");
        } else {
          const receive = (address: URL) =>
            Effect.promise(async () => (await fetch(address, { redirect: "error" })).status);

          const unrelated = new URL(redirect);
          unrelated.searchParams.set("state", "unrelated");
          assert.equal(yield* receive(unrelated), 400);
          assert.equal(yield* receive(redirect), 200);
        }

        const result = yield* finish;
        assert(result.success);
        const file = path.join(folder, "client.json");
        assert.equal((yield* fs.stat(file)).mode & 0o777, 0o600);
        assert(!(yield* fs.exists(path.join(folder, "agent.json"))));
        const contents = yield* fs.readFileString(file);

        const decodeAccount = Schema.decodeEffect(
          Schema.fromJsonString(
            Schema.Struct({
              hub: Schema.String,
              token: Schema.String,
              refresh: Schema.Struct({
                client_id: Schema.String,
                expires_at: Schema.Int,
                login: Schema.String,
                token: Schema.String,
              }),
            }),
          ),
        );

        const account = yield* decodeAccount(contents);
        assert(account.refresh.expires_at > 0);
        assert(account.refresh.token !== account.token);

        const status = yield* run("status");
        assert.equal(status.errors, "");
        assert(!status.output.includes(account.token) && !result.output.includes(account.token));
        assert.match(JSON.parse(status.output), {
          agent: null,
          client: { hub: url, source: "saved" },
        });

        const script = yield* start(
          { ...env, FLEETFROG_HUB_URL: url, FLEETFROG_TOKEN: account.token },
          ["status"],
        );

        const fromEnvironment = yield* script.finish;
        assert.equal(fromEnvironment.errors, "");
        assert(!fromEnvironment.output.includes(account.token));
        assert.deepEqual(JSON.parse(fromEnvironment.output), {
          agent: null,
          client: { hub: url, source: "environment" },
        });

        const invalid = yield* start(
          {
            ...env,
            FLEETFROG_HUB_URL: "https://user:private@hub.test",
            FLEETFROG_TOKEN: account.token,
          },
          ["status"],
        );

        const failure = yield* invalid.finish;
        assert(!failure.success);
        assert.equal(failure.output, "");
        assert(!failure.errors.includes(account.token) && !failure.errors.includes("private"));
        assert((yield* run("projects")).success);
        assert((yield* run("check-update")).success);
        assert(!(yield* fs.exists(path.join(folder, "agent.json"))));

        if (!manual) {
          yield* fs.writeFileString(
            path.join(folder, "agent.json"),
            JSON.stringify({
              machineId,
              agentUrl: "https://agent.example.test",
              token: randomUUID(),
            }),
            { mode: 0o600 },
          );
        }

        const expired = JSON.stringify({
          ...account,
          refresh: { ...account.refresh, expires_at: 0 },
        });

        yield* fs.writeFileString(file, expired);

        const results = yield* Effect.all([run("projects"), run("projects")], {
          concurrency: "unbounded",
        });

        assert(results.every(({ success }) => success));
        const renewed = yield* decodeAccount(yield* fs.readFileString(file));
        assert(renewed.token !== account.token && renewed.refresh.token !== account.refresh.token);
        assert.equal((yield* fs.stat(file)).mode & 0o777, 0o600);

        const grants = yield* SqlClient.SqlClient.use(
          (sql) => sql`select cli_machine from project_grants`,
        ).pipe(Effect.provide(database));

        assert.deepEqual(grants, [{ cli_machine: manual ? null : machineId }]);

        yield* fs.writeFileString(file, expired);
        assert((yield* run("projects")).success);
        const retried = yield* decodeAccount(yield* fs.readFileString(file));
        assert(retried.refresh.token === renewed.refresh.token && retried.token === renewed.token);

        const elsewhere = yield* start({ ...env, FLEETFROG_HUB_URL: "http://127.0.0.1:9" }, [
          "projects",
        ]);

        assert(!(yield* elsewhere.finish).success);
        assert((yield* run("logout")).success);
        assert(!(yield* fs.exists(file)));

        const revoked = yield* start(
          { ...env, FLEETFROG_HUB_URL: url, FLEETFROG_TOKEN: account.token },
          ["projects"],
        );

        assert(!(yield* revoked.finish).success);
        yield* fs.writeFileString(file, expired, { mode: 0o600 });
        const denied = yield* run("projects");
        assert(!denied.success);
        assert.contains(denied.errors, "Denied");
        assert.contains(denied.errors, "fleetfrog login");
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  );
}

test(
  "a proxy sign-in page leaves the unrevoked grant available for another logout",
  liveEffect(() =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const folder = yield* fs.makeTempDirectoryScoped();

      const server = yield* Effect.acquireRelease(
        Effect.sync(() =>
          createServer((_request, response) => response.end("<html>Sign in</html>")),
        ),
        (proxy) => Effect.sync(() => proxy.close()),
      );

      server.listen(0, "127.0.0.1");
      yield* Effect.promise(() => once(server, "listening"));
      const address = server.address();

      if (!address || Predicate.isString(address)) {
        throw new Error("Expected a test port");
      }

      const file = path.join(folder, "client.json");
      yield* fs.writeFileString(
        file,
        JSON.stringify({ hub: `http://127.0.0.1:${address.port}`, token: randomUUID() }),
        { mode: 0o600 },
      );

      const { finish } = yield* start(
        { HOME: folder, FLEETFROG_CONFIG_DIR: folder, FLEETFROG_INSTANCE: "test-signin" },
        ["logout"],
      );

      assert(!(yield* finish).success);
      assert(yield* fs.exists(file));
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);
