import { Effect, Fiber, Redacted, Stream, Schema } from "effect";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { LogEntry } from "@fleetfrog/protocol/domain/containerLogs";
import { liveEffect, testEffect } from "@fleetfrog/testing/effectTest";

import { demoContainers } from "../demo/demoContainers.ts";
import { logAccessRecorder } from "../machines/containerLogs.ts";
import { adminClient } from "./testFleetClient.ts";
import { connect, reply } from "./testMcpClient.ts";

test(
  "opening logs again within the hour shares a successful audit entry",
  testEffect(() =>
    Effect.gen(function* () {
      const record = yield* logAccessRecorder;
      let entries = 0;

      const audit = Effect.sync(() => {
        entries++;
      });

      yield* Effect.all([record("one", audit), record("one", audit), record("two", audit)], {
        concurrency: "unbounded",
      });
      assert.equal(entries, 2);
      yield* TestClock.adjust("59 minutes");
      yield* record("one", audit);
      assert.equal(entries, 2);
      yield* TestClock.adjust("1 minute");
      yield* record("one", audit);
      assert.equal(entries, 3);
      yield* record("three", Effect.fail("unavailable")).pipe(Effect.flip);
      yield* record("three", audit);
      assert.equal(entries, 4);
    }),
  ),
);

const entry = {
  at: "2026-01-01T00:00:00.123456789Z",
  stderr: true,
  text: "private fixture content",
};

test("timestamps preserve Docker nanoseconds and reject invalid dates", () => {
  assert(Schema.is(LogEntry)(entry));
  assert.equal(Schema.is(LogEntry)({ ...entry, at: "2026-15-21T16:23:51Z" }), false);
});

const viewer = Effect.fnUntraced(function* (allowed = true) {
  const { hub, owner, grant, machineId, next } = yield* adminClient({
    reportsContainers: true,
    readsContainerLogs: true,
    controlsContainers: true,
    allowedTiers: allowed ? ["containers", "container-control"] : ["containers"],
  });

  const access = (revision: number, containerControl: boolean) =>
    hub.rpc(owner, {
      _tag: "Update",
      id: grant.id,
      revision,
      label: "Workshop",
      historyRead: false,
      projects: "all",
      containersRead: true,
      containerControl,
    });

  const reading = demoContainers("studio", hub.now);
  assert(reading._tag === "Ready");
  const first = reading.inventory.containers[0];
  assert(first);
  yield* hub.agent.ReportContainers({ reading }, hub.asMachine);
  const input = { machine: machineId, container: first.id };
  const watch = hub.dashboard.WatchContainerLogs(input, { headers: { cookie: owner } });

  const answer = (requestId: string, running = true) =>
    hub.agent.ReportContainerLogs(
      {
        requestId,
        page: { entries: Redacted.make([entry]), limited: false, running, problem: null },
      },
      hub.asMachine,
    );

  const read = () => next("ReadContainerLogs").pipe(Effect.timeout("5 seconds"));

  return { hub, grant, next, input, answer, watch, read, access };
});

test(
  "a client needs separate control access and cannot receive logs after revocation",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, grant, input, answer, read, access, watch } = yield* viewer();
      const run = () => grant.client("ReadDockerLogs", input);
      assert.equal((yield* access(2, false)).outcome, "Success");
      assert.equal((yield* Effect.flip(run()))._tag, "Denied");
      assert.equal((yield* access(3, true)).outcome, "Success");
      const { call } = yield* connect(grant.env);

      const task = yield* call("containers-logs", { ...input, since: entry.at }).pipe(
        Effect.forkScoped,
      );

      const command = yield* read();
      assert.equal(command.window.lines, 100);
      assert.equal(command.window.since, entry.at);
      yield* answer(command.requestId);
      const result = yield* Fiber.join(task);
      assert.match(reply(result), { entries: [entry] });

      const rows =
        yield* hub.sql`select row_to_json(hub_events)::text as json from hub_events where event_json::text like '%ContainerLogsOpened%'`;

      assert.equal(rows.length, 1);
      assert.equal(JSON.stringify(rows).includes(entry.text), false);
      assert.equal(JSON.stringify(rows).includes("Workshop"), true);
      const failed = yield* call("containers-logs", input).pipe(Effect.forkScoped);
      const missing = yield* read();
      yield* hub.agent.ReportContainerLogs(
        {
          requestId: missing.requestId,
          page: { entries: Redacted.make([]), limited: false, running: false, problem: "Missing" },
        },
        hub.asMachine,
      );
      const failure = yield* Fiber.join(failed);
      assert.equal(failure.isError, true);
      assert.match(reply(failure), { reason: "ContainerLogsFailed" });
      const firstView = yield* watch.pipe(Stream.runHead, Effect.forkScoped);
      yield* answer((yield* read()).requestId);
      yield* Fiber.join(firstView);
      const secondView = yield* watch.pipe(Stream.runHead, Effect.forkScoped);
      yield* answer((yield* read()).requestId);
      yield* Fiber.join(secondView);

      const opens =
        yield* hub.sql`select client_label from hub_events where event_json::text like '%ContainerLogsOpened%' order by client_label`;

      assert.deepEqual(
        opens.map((row) => row.client_label),
        ["Workshop", null],
      );
      const pending = yield* run().pipe(Effect.flip, Effect.forkScoped);
      const request = yield* read();
      yield* access(4, false);
      yield* answer(request.requestId);
      assert.equal((yield* Fiber.join(pending))._tag, "Denied");
    }),
  ),
);

test(
  "inventory alone cannot open a dashboard log stream",
  liveEffect(() =>
    Effect.gen(function* () {
      const { watch } = yield* viewer(false);
      const pages = yield* Stream.runCollect(watch);
      assert.equal(pages[0]?.problem, "Denied");
    }),
  ),
);

test(
  "following uses the previous timestamp and closing cancels the outstanding read",
  liveEffect(() =>
    Effect.gen(function* () {
      const { watch, read, answer, next } = yield* viewer();
      const task = yield* watch.pipe(Stream.runDrain, Effect.forkScoped);
      const initial = yield* read();
      assert.equal(initial.window.since, null);
      assert.equal(initial.window.lines, 500);
      yield* answer(initial.requestId, false);
      const update = yield* read();
      assert.equal(update.window.since, entry.at);
      yield* answer(update.requestId, true);
      const afterStart = yield* read();
      yield* Fiber.interrupt(task);
      const cancel = yield* next("CancelContainerLogs").pipe(Effect.timeout("5 seconds"));
      assert.equal(cancel.requestId, afterStart.requestId);
    }),
  ),
);
