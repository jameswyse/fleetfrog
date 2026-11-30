import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { Deferred, Effect, Fiber, Predicate } from "effect";
import { assert, describe, test } from "ubqtest";

import { liveEffect, testEffect } from "@fleetfrog/testing/effectTest";

import {
  fakeT3CodeApp,
  installFakeT3CodeCli,
  supportedDescriptor,
} from "../testing/fakeT3CodeApp.ts";
import { openFixtureDatabase } from "../testing/fixtureDatabase.ts";
import {
  runningT3CodeServer,
  startT3CodeProcess,
  writeT3CodeRuntime,
} from "../testing/t3CodeServer.ts";
import { temporaryDirectory } from "../testing/temporaryDirectory.ts";
import { makeT3CodeUpdater } from "./updateT3Code.ts";

import type { T3CodeUpdateOutcome } from "@fleetfrog/protocol/domain/t3CodeUpdate";

import type { AuditEntry } from "../audit/auditLog.ts";
import type { ConfigUnavailable } from "../config/agentConfig.ts";
import type { AgentPolicy } from "../config/agentPolicy.ts";
import type { FakeAppSocket } from "../testing/fakeT3CodeApp.ts";
import type { T3CodeUpdateSession } from "./updateT3Code.ts";

const allowed: AgentPolicy = { allowedTiers: ["git", "cleanup", "update", "t3code"] };

function addWorkingThread(file: string, id: string) {
  const database = openFixtureDatabase(file);

  database.exec(`
    insert into projection_threads values ('${id}', 'project', '${id}', null, null, null,
      '2026-10-13T00:00:00.000Z', 0, 0);
    insert into projection_thread_sessions values ('${id}', 'running', null);
  `);
  database.close();
}

function createDatabase(file: string, workingThreads: number) {
  const database = openFixtureDatabase(file);

  database.exec(`
    create table effect_sql_migrations (migration_id integer primary key, created_at text, name text);
    insert into effect_sql_migrations values (54, '2026-09-25', 'ProjectionThreadsAutoSettleDisabledAt');
    create table projection_projects (project_id text primary key, title text, workspace_root text,
      project_icon_json text, favicon_path text, auto_pull integer, updated_at text, deleted_at text);
    create table projection_threads (thread_id text primary key, project_id text, title text,
      worktree_path text, archived_at text, deleted_at text, updated_at text,
      pending_approval_count integer, pending_user_input_count integer);
    create table projection_thread_sessions (thread_id text primary key, status text, active_turn_id text);
    insert into projection_projects values
      ('project', 'FleetFrog', '${path.dirname(file)}', null, null, 0, '2026-10-13T00:00:00.000Z', null);
  `);

  database.close();

  for (let index = 0; index < workingThreads; index += 1) {
    addWorkingThread(file, `thread-${index}`);
  }
}

const setUp = (options: { readonly loadPolicy?: Effect.Effect<AgentPolicy, ConfigUnavailable> }) =>
  Effect.gen(function* () {
    const home = yield* temporaryDirectory("fleetfrog-t3update-");
    const userdata = path.join(home, "userdata");

    mkdirSync(userdata);

    const database = path.join(userdata, "state.sqlite");
    const audit: Array<AuditEntry> = [];

    const updater = makeT3CodeUpdater({
      database: () => database,
      loadPolicy: options.loadPolicy ?? Effect.succeed(allowed),
      audit: (entry) => Effect.sync(() => audit.push(entry)),
    });

    const session = () => {
      const reports: Array<{ version: string; outcome: T3CodeUpdateOutcome }> = [];
      let open = true;
      let rescans = 0;

      const hub: T3CodeUpdateSession = {
        open: () => open,
        report: (version, outcome) => Effect.sync(() => reports.push({ version, outcome })),
        rescan: Effect.sync(() => {
          rescans += 1;
        }),
      };

      return {
        reports,
        rescans: () => rescans,
        close: () => {
          open = false;
        },
        update: (version: string) => updater.update(version, hub),
      };
    };

    const { reports, rescans, update } = session();

    return { home, userdata, database, audit, session, reports, rescans, update };
  });

const failedWith = (message: string) => [
  { version: "0.0.47", outcome: { _tag: "Failed", message } satisfies T3CodeUpdateOutcome },
];

describe("makeT3CodeUpdater", () => {
  test(
    "refuses when the machine's owner hasn't allowed T3 Code updates",
    testEffect(() =>
      Effect.gen(function* () {
        const { userdata, reports, audit, rescans, update } = yield* setUp({
          loadPolicy: Effect.succeed({ allowedTiers: ["git"] }),
        });

        yield* runningT3CodeServer(userdata, true);
        yield* update("0.0.47");

        assert.deepEqual(
          reports,
          failedWith(
            "This machine's owner hasn't allowed T3 Code updates from the hub. Run fleetfrog allow t3code on it.",
          ),
        );
        assert.deepEqual(audit, []);
        assert.equal(rescans(), 0);
      }),
    ),
  );

  test(
    "refuses when T3 Code's server isn't running",
    testEffect(() =>
      Effect.gen(function* () {
        const { reports, update } = yield* setUp({});

        yield* update("0.0.47");

        assert.deepEqual(reports, failedWith("T3 Code's server isn't running."));
      }),
    ),
  );

  test(
    "refuses when it can't read all of T3 Code's database",
    testEffect(() =>
      Effect.gen(function* () {
        const missing = yield* setUp({});

        yield* runningT3CodeServer(missing.userdata, true);
        yield* missing.update("0.0.47");

        const unreadable = yield* setUp({});

        yield* runningT3CodeServer(unreadable.userdata, true);
        writeFileSync(unreadable.database, "not a database");
        yield* unreadable.update("0.0.47");

        const partial = yield* setUp({});

        yield* runningT3CodeServer(partial.userdata, true);
        createDatabase(partial.database, 0);

        const database = openFixtureDatabase(partial.database);

        database.exec(`
        insert into projection_threads values ('garbled', 'project', 'Garbled', null, null, null,
          'not a date', 0, 0);
        insert into projection_thread_sessions values ('garbled', 'running', null);
      `);
        database.close();
        yield* partial.update("0.0.47");

        const refusal = failedWith(
          "FleetFrog can't read all of T3 Code's database here, so it can't tell whether a thread is running. Update T3 Code on the machine itself.",
        );

        assert.deepEqual(
          [...missing.reports, ...unreadable.reports, ...partial.reports],
          [...refusal, ...refusal, ...refusal],
        );
      }),
    ),
  );

  test(
    "waits for T3 Code's working threads to finish",
    testEffect(() =>
      Effect.gen(function* () {
        const one = yield* setUp({});

        yield* runningT3CodeServer(one.userdata, true);
        createDatabase(one.database, 1);
        yield* one.update("0.0.47");

        const two = yield* setUp({});

        yield* runningT3CodeServer(two.userdata, true);
        createDatabase(two.database, 2);
        yield* two.update("0.0.47");

        assert.deepEqual(
          [...one.reports, ...two.reports],
          [
            ...failedWith("T3 Code is running 1 thread. Try again when it finishes."),
            ...failedWith("T3 Code is running 2 threads. Try again when they finish."),
          ],
        );
      }),
    ),
  );

  test(
    "reports a failed updater with the end of its output",
    testEffect(() =>
      Effect.gen(function* () {
        const { userdata, database, reports, audit, rescans, update } = yield* setUp({});

        yield* runningT3CodeServer(userdata, true);
        createDatabase(database, 0);
        yield* update("0.0.47");

        const [report] = reports;

        assert.match(
          report?.outcome._tag === "Failed" ? report.outcome.message : null,
          /^T3 Code's updater exited with code 1\.\n\S/,
        );
        assert.deepEqual(audit, []);
        assert.equal(rescans(), 0);
      }),
    ),
  );

  test(
    "runs one T3 Code update at a time across sessions",
    testEffect(() =>
      Effect.gen(function* () {
        const policyRequested = yield* Deferred.make<void>();
        const policy = yield* Deferred.make<AgentPolicy>();

        const { session } = yield* setUp({
          loadPolicy: Deferred.succeed(policyRequested, undefined).pipe(
            Effect.andThen(Deferred.await(policy)),
          ),
        });

        const ended = session();
        const next = session();
        const first = yield* Effect.forkChild(ended.update("0.0.47"));

        yield* Deferred.await(policyRequested);
        ended.close();
        yield* next.update("0.0.47");
        yield* Deferred.succeed(policy, { allowedTiers: [] });
        yield* Fiber.join(first);

        assert.deepEqual(next.reports, failedWith("T3 Code is already updating."));
        assert.deepEqual(ended.reports, []);
      }),
    ),
  );
});

const progress = (stage: string) => ({
  _tag: "Chunk",
  requestId: "1",
  values: [{ type: "progress", stage }],
});

const complete = (targetVersion: string) => ({
  _tag: "Chunk",
  requestId: "1",
  values: [
    {
      type: "complete",
      result: { targetVersion, method: "desktop-app", desktopUpdateToken: "prepared-1" },
    },
  ],
});

const prepared = { _tag: "Exit", requestId: "1", exit: { _tag: "Success", value: null } };

const setUpApp = (options: {
  readonly descriptor?: unknown;
  readonly onPrepare: (socket: FakeAppSocket, database: string) => void;
  readonly onCommit?: (socket: FakeAppSocket) => void;
}) =>
  Effect.gen(function* () {
    const testCase = yield* setUp({});
    const calls = installFakeT3CodeCli(testCase.home);

    createDatabase(testCase.database, 0);

    const app = yield* fakeT3CodeApp({
      descriptor: options.descriptor,
      onPrepare: (socket) => options.onPrepare(socket, testCase.database),
      onCommit: options.onCommit,
    });

    yield* runningT3CodeServer(testCase.userdata, false, { port: app.port });

    return { ...testCase, calls, received: app.received };
  });

const requests = (received: ReadonlyArray<unknown>) =>
  received.flatMap((message) => (Predicate.hasProperty(message, "tag") ? [message.tag] : []));

const revocations = (calls: () => ReadonlyArray<string>, home: string) =>
  calls()
    .filter((call) => call.startsWith("auth session revoke"))
    .map((call) => call.replace(home, "<home>"));

describe("makeT3CodeUpdater for T3 Code's desktop app", () => {
  test(
    "prepares the update, installs it and waits for the app to relaunch",
    liveEffect(() =>
      Effect.gen(function* () {
        const relaunched = yield* startT3CodeProcess("0.0.47");

        const testCase = yield* setUpApp({
          onPrepare: (socket) => {
            socket.send({ _tag: "Ping" });
            socket.send(progress("downloading"));
            socket.send([progress("installing"), complete("0.0.47"), prepared]);
          },
          onCommit: (socket) => {
            socket.close();
            setTimeout(() => {
              writeT3CodeRuntime(path.dirname(testCase.database), { pid: relaunched });
            }, 200);
          },
        });

        yield* testCase.update("0.0.50");

        assert.deepEqual(testCase.reports, [{ version: "0.0.47", outcome: { _tag: "Updated" } }]);
        assert.equal(testCase.rescans(), 1);
        assert.deepEqual(testCase.audit, [
          { event: "T3CodeUpdated", previousVersion: "0.0.46", version: "0.0.47" },
        ]);
        assert.deepEqual(testCase.received, [
          {
            _tag: "Request",
            id: "1",
            tag: "server.updateServerWithProgress",
            payload: { targetVersion: "0.0.50" },
            headers: [],
          },
          { _tag: "Pong" },
          { _tag: "Ack", requestId: "1" },
          { _tag: "Ack", requestId: "1" },
          { _tag: "Ack", requestId: "1" },
          {
            _tag: "Request",
            id: "2",
            tag: "server.commitDesktopUpdate",
            payload: { requestId: "prepared-1" },
            headers: [],
          },
        ]);
        assert.equal(
          testCase.calls()[0],
          `auth session issue --base-dir ${testCase.home} --scope environment:maintain --scope orchestration:read --ttl 30m --label FleetFrog --json`,
        );
        assert.deepEqual(revocations(testCase.calls, testCase.home), [
          "auth session revoke session-1 --base-dir <home>",
        ]);
      }),
    ),
  );

  test(
    "reports the reason T3 Code's app gives for not updating",
    liveEffect(() =>
      Effect.gen(function* () {
        const testCase = yield* setUpApp({
          onPrepare: (socket) =>
            socket.send({
              _tag: "Exit",
              requestId: "1",
              exit: {
                _tag: "Failure",
                cause: [
                  {
                    _tag: "Fail",
                    error: {
                      _tag: "ServerSelfUpdateError",
                      reason: "T3 Code is already up to date.",
                    },
                  },
                ],
              },
            }),
        });

        yield* testCase.update("0.0.47");

        assert.deepEqual(testCase.reports, failedWith("T3 Code is already up to date."));
        assert.deepEqual(requests(testCase.received), ["server.updateServerWithProgress"]);
        assert.equal(revocations(testCase.calls, testCase.home).length, 1);
      }),
    ),
  );

  test(
    "doesn't install a version that isn't newer than the running one",
    liveEffect(() =>
      Effect.gen(function* () {
        const testCase = yield* setUpApp({
          descriptor: { ...supportedDescriptor, serverVersion: "0.0.47" },
          onPrepare: (socket) => socket.send([complete("0.0.47"), prepared]),
        });

        yield* testCase.update("0.0.47");

        assert.deepEqual(
          testCase.reports,
          failedWith("T3 Code's app offered 0.0.47, which isn't newer than 0.0.47."),
        );
        assert.deepEqual(requests(testCase.received), ["server.updateServerWithProgress"]);
        assert.equal(revocations(testCase.calls, testCase.home).length, 1);
      }),
    ),
  );

  test(
    "doesn't install the update when a thread starts working while it downloads",
    liveEffect(() =>
      Effect.gen(function* () {
        const testCase = yield* setUpApp({
          onPrepare: (socket, database) => {
            addWorkingThread(database, "started");
            socket.send([complete("0.0.47"), prepared]);
          },
        });

        yield* testCase.update("0.0.47");

        assert.deepEqual(
          testCase.reports,
          failedWith("T3 Code is running 1 thread. Try again when it finishes."),
        );
        assert.deepEqual(requests(testCase.received), ["server.updateServerWithProgress"]);
        assert.equal(revocations(testCase.calls, testCase.home).length, 1);
      }),
    ),
  );

  test(
    "refuses a version of T3 Code's app it doesn't support",
    liveEffect(() =>
      Effect.gen(function* () {
        const testCase = yield* setUpApp({
          descriptor: {
            ...supportedDescriptor,
            capabilities: { ...supportedDescriptor.capabilities, serverSelfUpdate: "boot-service" },
          },
          onPrepare: () => {},
        });

        yield* testCase.update("0.0.47");

        assert.deepEqual(
          testCase.reports,
          failedWith("FleetFrog doesn't support updating this version of T3 Code's desktop app."),
        );
        assert.deepEqual(testCase.received, []);
        assert.equal(revocations(testCase.calls, testCase.home).length, 1);
      }),
    ),
  );

  test(
    "needs the desktop app's command-line tool",
    liveEffect(() =>
      Effect.gen(function* () {
        const testCase = yield* setUp({});

        createDatabase(testCase.database, 0);
        yield* runningT3CodeServer(testCase.userdata, false, { port: 1 });
        yield* testCase.update("0.0.47");

        assert.deepEqual(
          testCase.reports,
          failedWith(
            `Couldn't find T3 Code's command-line tool at ${path.join(testCase.home, "bin", "t3")}.`,
          ),
        );
      }),
    ),
  );
});
