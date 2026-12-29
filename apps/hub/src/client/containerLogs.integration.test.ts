import { Effect, Fiber, Redacted, Stream, Schema } from "effect";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { advanceLogCursor, LogEntry } from "@fleetfrog/protocol/domain/containerLogs";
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

test(
  "following does not replay a quiet mixed stream when stderr arrives out of order",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, watch, read } = yield* viewer();
      const task = yield* watch.pipe(Stream.take(4), Stream.runCollect, Effect.forkScoped);
      const rows = [20, 10];

      const poll = Effect.fnUntraced(function* () {
        const { requestId, window } = yield* read();
        const since = Number(window.since?.split(".")[1]?.slice(0, -1).padEnd(9, "0") ?? -1);
        const start = rows.findIndex((n) => n > since);

        const entries = (start < 0 ? [] : rows.slice(start)).map((n) => ({
          ...entry,
          stderr: n !== 20,
          at: "2026-01-01T00:00:00." + String(n).padStart(9, "0") + "Z",
          text: String(n),
        }));

        yield* hub.agent.ReportContainerLogs(
          {
            requestId,
            page: { entries: Redacted.make(entries), limited: false, running: true, problem: null },
          },
          hub.asMachine,
        );
      });

      yield* poll();
      yield* poll();
      rows.push(15);
      yield* poll();
      rows.push(30);
      yield* poll();
      const pages = yield* Fiber.join(task);
      assert.deepEqual(
        pages.map((page) => Redacted.value(page.entries).map((line) => line.text)),
        [["20", "10"], [], ["15"], ["30"]],
      );
    }),
  ),
);

test(
  "replacing the agent during a read discards the reply and reports the interruption",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, watch, read, input, answer } = yield* viewer();
      const task = yield* watch.pipe(Stream.runCollect, Effect.forkScoped);
      const first = yield* read();
      yield* hub.agents
        .connect({
          machineId: input.machine,
          capabilities: {
            reportsContainers: true,
            readsContainerLogs: true,
            controlsContainers: true,
            policyReadable: true,
            updatesItself: false,
            allowedTiers: ["containers", "container-control"],
          },
        })
        .pipe(Effect.asVoid);
      yield* answer(first.requestId);
      const pages = yield* Fiber.join(task);
      assert.deepEqual(
        pages.map((page) => Redacted.value(page.entries)),
        [[]],
      );
      assert.equal(pages[0]?.problem, "Interrupted");
    }),
  ),
);

test("resuming uses the greatest timestamp across different fractional precisions", () => {
  const stamp = (fraction: string) => ({ ...entry, at: "2026-01-01T00:00:00" + fraction + "Z" });
  const cursor = advanceLogCursor({}, [stamp(".00000002"), stamp(".000000010"), stamp("")]);
  assert.deepEqual(cursor, {
    since: stamp(".00000002").at,
    overlap: { tail: stamp("").at, rows: 2 },
  });
  assert.deepEqual(advanceLogCursor(cursor, []), cursor);
  assert.deepEqual(advanceLogCursor(cursor, [stamp(".000000021")]), {
    since: stamp(".000000021").at,
  });
});

test("following resets after a clock correction puts the old peak outside Docker's tail", () => {
  const future = { ...entry, at: "2026-01-01T00:02:00Z" };

  const rows = Array.from({ length: 500 }, (_, index) => ({
    ...entry,
    at: new Date(Date.parse("2026-01-01T00:00:00Z") + index).toISOString(),
  }));

  const cursor = advanceLogCursor({}, [future, ...rows.slice(0, 499)]);
  assert.equal(cursor.since, future.at);
  assert.deepEqual(advanceLogCursor(cursor, rows.slice(-1)), { since: "2026-01-01T00:00:00.499Z" });
});
