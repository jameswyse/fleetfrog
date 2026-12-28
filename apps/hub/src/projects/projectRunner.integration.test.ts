import { randomUUID } from "node:crypto";

import { NodeServices } from "@effect/platform-node";
import { PgClient } from "@effect/sql-pg";
import {
  Config,
  Context,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Redacted,
  Schedule,
  Schema,
} from "effect";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { type Client, makeClient } from "@fleetfrog/protocol/dashboard/clientApi";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { freePort } from "../../../../tools/e2e/freePort.ts";
import { lockHistory } from "../history/lockHistory.ts";

const connect = (url: string) =>
  Layer.build(PgClient.layer({ url: Redacted.make(url), maxConnections: 1 })).pipe(
    Effect.map(Context.get(SqlClient.SqlClient)),
  );

const emptyDatabase = Effect.gen(function* () {
  const url = new URL(Redacted.value(yield* Config.Redacted("FLEETFROG_TEST_DATABASE_URL")));
  const admin = yield* connect(url.href);
  const name = "hub_" + randomUUID().replaceAll("-", "");

  yield* Effect.acquireRelease(admin`create database ${admin(name)}`, () =>
    admin`drop database ${admin(name)} with (force)`.pipe(
      Effect.retry({ schedule: Schedule.spaced("100 millis"), times: 50 }),
      Effect.orDie,
    ),
  );

  url.pathname = name;

  return url.href;
});

const decodeOwners = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ id: UserId })));

const hubEnvironment = (database: string, dataDirectory: string) => ({
  FLEETFROG_DATABASE_URL: database,
  FLEETFROG_DATA_DIR: dataDirectory,
  FLEETFROG_CHECK_FOR_RELEASES: "false",
});

const startHub = Effect.fnUntraced(function* (database: string, dataDirectory: string) {
  const port = yield* Effect.promise(freePort);
  const agentPort = yield* Effect.promise(freePort);
  const url = `http://127.0.0.1:${port}`;

  const process_ = yield* ChildProcess.make(process.execPath, ["src/main.ts"], {
    env: {
      ...hubEnvironment(database, dataDirectory),
      FLEETFROG_HOST: "127.0.0.1",
      FLEETFROG_DASHBOARD_PORT: String(port),
      FLEETFROG_AGENT_PORT: String(agentPort),
    },
    extendEnv: true,
    stdout: "inherit",
    stderr: "inherit",
    forceKillAfter: "5 seconds",
  });

  const stopped = process_.exitCode.pipe(
    Effect.flatMap((code) =>
      Effect.die(new Error(`The hub exited with ${code} before it started`)),
    ),
  );

  yield* HttpClient.get(`${url}/health`).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.retry(Schedule.spaced("50 millis")),
    Effect.raceFirst(stopped),
  );

  return { url, kill: process_.kill({ killSignal: "SIGKILL" }) };
});

const createOwner = Effect.fnUntraced(function* (
  url: string,
  database: string,
  dataDirectory: string,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const answer = yield* spawner.string(
    ChildProcess.make(process.execPath, ["src/command.ts", "set-up-code"], {
      env: hubEnvironment(database, dataDirectory),
      extendEnv: true,
      stderr: "inherit",
    }),
  );

  const response = yield* Effect.promise((signal) =>
    fetch(`${url}/auth/set-up`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        code: answer.split("\n", 1)[0],
        email: "orchard@example.test",
        displayName: "Orchard owner",
        password: randomUUID(),
      }),
      signal,
    }),
  );

  const [cookie] = response.headers.getSetCookie();
  assert(cookie);

  return { cookie: cookie.split(";")[0] };
});

// oxlint-disable-next-line wyse/no-test-timeout-overrides -- starting the hub twice took 28 seconds on a busy computer
test(
  "saves every project edit once when the hub is killed while saving",
  { timeout: 90_000 },
  liveEffect(() =>
    Effect.gen(function* () {
      const files = yield* FileSystem.FileSystem;
      const dataDirectory = yield* files.makeTempDirectoryScoped();
      const database = yield* emptyDatabase;
      const sql = yield* connect(database);
      const killed = yield* startHub(database, dataDirectory);
      const headers = yield* createOwner(killed.url, database, dataDirectory);
      const before = yield* makeClient({ url: killed.url, headers });
      const projects = Array.from({ length: 16 }, () => randomUUID());

      yield* Effect.forEach(projects, (projectId) =>
        before("Create", { projectId, commandId: randomUUID(), name: "Orchard" }),
      );

      const saveAll = (client: Client) =>
        Effect.forEach(
          projects,
          (projectId) =>
            Effect.exit(
              client("Rename", { projectId, commandId: projectId, revision: 1, name: "Pear tree" }),
            ),
          { concurrency: "unbounded" },
        );

      const saving = yield* sql.withTransaction(
        Effect.gen(function* () {
          const [owner] = yield* sql`select id from hub.users`.pipe(Effect.flatMap(decodeOwners));
          assert(owner);
          yield* lockHistory(owner.id);

          const saves = yield* Effect.forkScoped(saveAll(before));

          const pending = yield* sql`select 1 from hub.projects where pending is not null`.pipe(
            Effect.repeat({
              until: (rows) => rows.length > 0 || saves.pollUnsafe() !== undefined,
            }),
          );

          assert(pending.length > 0);
          yield* killed.kill;

          return saves;
        }).pipe(Effect.provideService(SqlClient.SqlClient, sql)),
      );

      assert((yield* Fiber.join(saving)).some(Exit.isFailure));

      const restarted = yield* startHub(database, dataDirectory);
      const after = yield* makeClient({ url: restarted.url, headers });

      for (const answer of yield* saveAll(after)) {
        assert(Exit.isSuccess(answer));
        assert.equal(answer.value.revision, 2);
      }

      const saved = yield* after("ReadProjects", {});

      assert.deepEqual(
        saved.projects.map(({ revision, name }) => ({ revision, name })),
        projects.map(() => ({ revision: 2, name: "Pear tree" })),
      );
    }).pipe(Effect.provide([NodeServices.layer, FetchHttpClient.layer])),
  ),
);
