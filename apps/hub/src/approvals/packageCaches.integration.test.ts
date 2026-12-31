import { Effect, Fiber } from "effect";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { adminClient } from "../client/testFleetClient.ts";
import { approvalPage, receiptOf, waiting } from "./testApprovals.ts";

const cache = {
  tool: "go",
  version: "go1.26.8",
  path: "/cache/go-build",
  otherPaths: [],
  bytes: 5_000_000_000,
  stamp: "a".repeat(64),
} as const;

const setup = Effect.fnUntraced(function* () {
  const client = yield* adminClient({ cleansPackageCaches: true, allowedTiers: ["cleanup"] });
  const { hub, grant, owner, machineId: machine, next } = client;
  const choice = { machine, tool: cache.tool, stamp: cache.stamp };
  const headers = { headers: { cookie: owner } };
  const read = () => grant.client("ReadPackageCaches", { machine });

  const measure = Effect.fnUntraced(function* (dashboard = false) {
    const scan = yield* (
      dashboard ? hub.dashboard.MeasurePackageCaches({ machine }, headers) : read()
    ).pipe(Effect.forkScoped);

    const { requestId } = yield* next("MeasurePackageCaches").pipe(Effect.timeout("5 seconds"));
    const result = { _tag: "Measured", caches: [cache] } as const;
    yield* hub.agent.ReportPackageCaches({ requestId, result }, hub.asMachine);
    assert.deepEqual(yield* Fiber.join(scan), result);
  });

  const request = () => grant.client("RequestPackageCacheCleanup", choice);
  const clean = () => hub.dashboard.CleanPackageCache(choice, headers);

  return { ...client, choice, read, request, measure, clean, page: approvalPage(hub, owner) };
});

test(
  "only the person can approve the measured cache and the same approval never runs twice",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, grant, next, measure, choice, clean, request, page, list } = yield* setup();
      assert.equal((yield* Effect.flip(request()))._tag, "InvalidAction");
      yield* measure();
      assert.equal((yield* clean())._tag, "Skipped");
      assert.equal(
        (yield* Effect.flip(
          grant.client("RequestPackageCacheCleanup", { ...choice, tool: "pnpm" }),
        ))._tag,
        "InvalidAction",
      );
      const { requestId: id } = yield* receiptOf(yield* request());
      const shown = waiting(yield* page.show(id));
      assert.match(shown, {
        action: "CleanPackageCache",
        problem: null,
        findings: { _tag: "CleanPackageCache", cache },
      });
      assert.equal((yield* page.approve(id, "stale"))._tag, "Waiting");
      const approve = () => page.approve(id, shown.revision);
      const running = yield* approve().pipe(Effect.forkScoped);
      const command = yield* next("CleanPackageCache").pipe(Effect.timeout("5 seconds"));
      assert.deepEqual(command, {
        _tag: "CleanPackageCache",
        requestId: command.requestId,
        tool: "go",
        stamp: cache.stamp,
      });
      assert.equal((yield* approve())._tag, "Running");
      yield* hub.agent.ReportPackageCaches(
        { requestId: command.requestId, result: { _tag: "Cleaned", nowBytes: 0 } },
        hub.asMachine,
      );
      const done = yield* Fiber.join(running);
      assert.match(done, { _tag: "Finished", done: 1, outcome: null });
      assert.deepEqual(yield* approve(), done);
      assert.equal((yield* Effect.flip(request()))._tag, "InvalidAction");
      assert.match((yield* list("requests", id)).current, [
        {
          requestId: id,
          state: "Done",
          cache: { beforeBytes: cache.bytes, result: { _tag: "Cleaned", nowBytes: 0 } },
        },
      ]);
    }),
  ),
);

test(
  "revoking fleet actions blocks pending cache approvals and new measurements",
  liveEffect(() =>
    Effect.gen(function* () {
      const { measure, request, page, access, read } = yield* setup();
      yield* measure();
      const { requestId: id } = yield* receiptOf(yield* request());
      const shown = waiting(yield* page.show(id));
      yield* access(2, false);
      assert.match(yield* page.approve(id, shown.revision), {
        _tag: "Waiting",
        findings: null,
        problem: /access/,
      });
      assert.equal((yield* Effect.flip(read()))._tag, "Denied");
    }),
  ),
);

test(
  "a dashboard scan can be used once and disconnects leave the result unconfirmed",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, machineId, measure, clean, next } = yield* setup();
      yield* measure(true);
      const running = yield* clean().pipe(Effect.forkScoped);
      yield* next("CleanPackageCache").pipe(Effect.timeout("5 seconds"));
      assert.equal((yield* clean())._tag, "Skipped");
      yield* hub.agents.disconnect(machineId);
      assert.match(yield* Fiber.join(running).pipe(Effect.timeout("5 seconds")), {
        _tag: "Failed",
        message: /disconnected/,
      });
    }),
  ),
);

test(
  "turning off repos during a scan discards the reply and its stamp",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, owner, machineId, next, read, request } = yield* setup();
      const scan = yield* read().pipe(Effect.forkScoped);
      const { requestId } = yield* next("MeasurePackageCaches").pipe(Effect.timeout("5 seconds"));

      const setRepos = (enabled: boolean) =>
        hub.dashboard.SetMachineFeature(
          { machineId, feature: "repositories", enabled },
          { headers: { cookie: owner } },
        );

      yield* setRepos(false);
      yield* hub.agent.ReportPackageCaches(
        { requestId, result: { _tag: "Measured", caches: [cache] } },
        hub.asMachine,
      );
      assert.equal((yield* Fiber.join(scan))._tag, "Skipped");
      yield* setRepos(true);
      assert.equal((yield* Effect.flip(request()))._tag, "InvalidAction");
    }),
  ),
);
