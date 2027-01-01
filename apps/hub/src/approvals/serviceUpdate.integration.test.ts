import { Effect, Fiber } from "effect";
import { assert, test } from "ubqtest";

import { cleanupCandidates } from "@fleetfrog/protocol/domain/containerCleanup";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { adminClient } from "../client/testFleetClient.ts";
import { demoContainers } from "../demo/demoContainers.ts";
import { approvalPage, receiptOf, waiting } from "./testApprovals.ts";

import type { ServiceReview } from "@fleetfrog/protocol/domain/serviceUpdate";

const setup = Effect.fnUntraced(function* (allowed = true, reviewed: Partial<ServiceReview> = {}) {
  const client = yield* adminClient({
    reportsContainers: true,
    controlsContainers: true,
    updatesServices: true,
    allowedTiers: allowed ? ["containers", "container-control"] : ["containers"],
  });

  const { hub, owner, grant, machineId, next } = client;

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
  yield* hub.agent.ReportContainers({ reading }, hub.asMachine);
  const c = reading.inventory.containers.find((item) => item.service === "web");
  assert(c);

  const review = {
    id: c.id,
    name: c.name,
    tag: c.image,
    previous: c.imageId,
    target: "new",
    settings: "settings",
    digest: "digest",
    changes: ["Cmd"],
    volumes: ["records"],
    shared: [],
    ...reviewed,
  };

  const ask = () => grant.client("RequestServiceUpdate", { machine: machineId, container: c.id });

  const request = Effect.fnUntraced(function* () {
    const asking = yield* ask().pipe(Effect.forkScoped);
    const command = yield* next("UpdateService").pipe(Effect.timeout("5 seconds"));
    assert.deepEqual(command.request, { action: "review", id: c.id });
    yield* hub.agent.ReportContainerControl(
      { requestId: command.requestId, result: { changed: [], problem: null, review } },
      hub.asMachine,
    );

    return yield* receiptOf(yield* Fiber.join(asking));
  });

  return { ...client, access, reading, c, review, request, ask, page: approvalPage(hub, owner) };
});

test(
  "a client needs container control and each update needs its own approval",
  liveEffect(() =>
    Effect.gen(function* () {
      const { access, request, ask, page, next, hub, review, list } = yield* setup();
      yield* access(2, false);
      assert.equal((yield* Effect.flip(ask()))._tag, "Denied");
      yield* access(3, true);
      const { requestId: id } = yield* request();
      const shown = waiting(yield* page.show(id));
      assert.match(shown, {
        problem: null,
        action: "UpdateService",
        findings: { _tag: "UpdateService", action: "update", review },
      });
      assert.equal((yield* page.approve(id, "stale"))._tag, "Waiting");
      const approve = () => page.approve(id, shown.revision);
      const approving = yield* approve().pipe(Effect.forkScoped);
      const command = yield* next("UpdateService").pipe(Effect.timeout("5 seconds"));
      assert.deepEqual(command.request, { action: "update", review });
      assert.equal((yield* approve())._tag, "Running");
      yield* hub.agent.ReportContainerControl(
        { requestId: command.requestId, result: { changed: [review.name], problem: null } },
        hub.asMachine,
      );
      const done = yield* Fiber.join(approving);
      assert.match(done, { _tag: "Finished", outcome: null, done: 1 });
      assert.deepEqual(yield* approve(), done);
      assert.match((yield* list("requests", id)).current, [{ state: "Done" }]);
    }),
  ),
);

test(
  "a review marks hidden characters and still updates exactly what was reviewed",
  liveEffect(() =>
    Effect.gen(function* () {
      const files = (path: string, runtime: string) => ({
        count: 1,
        paths: [path],
        fingerprint: "one",
        runtime: { count: 1, paths: [runtime] },
      });

      const { hub, access, request, page, next, review } = yield* setup(true, {
        target: "new\u{200B}",
        volumes: ["records\u{200B}"],
        files: files("/app/\u{202E}gnp.sdrocer", "/run/\u{2066}lock"),
      });

      yield* access(2, true);
      const { requestId: id } = yield* request();
      const shown = waiting(yield* page.show(id));
      assert(shown.findings?._tag === "UpdateService");
      assert.deepEqual(shown.findings.review, {
        ...review,
        target: "new\u{FFFD}",
        volumes: ["records\u{FFFD}"],
        files: files("/app/\u{FFFD}gnp.sdrocer", "/run/\u{FFFD}lock"),
      });
      const approving = yield* page.approve(id, shown.revision).pipe(Effect.forkScoped);
      const command = yield* next("UpdateService").pipe(Effect.timeout("5 seconds"));
      assert.deepEqual(command.request, { action: "update", review });
      yield* hub.agent.ReportContainerControl(
        {
          requestId: command.requestId,
          result: { changed: [], problem: "Check \u{202E}sdrocer" },
        },
        hub.asMachine,
      );
      assert.match(yield* Fiber.join(approving), {
        _tag: "Finished",
        outcome: { _tag: "Failed", message: "Check \u{FFFD}sdrocer" },
      });
    }),
  ),
);

test(
  "revoking container control invalidates an open review",
  liveEffect(() =>
    Effect.gen(function* () {
      const { access, request, page } = yield* setup();
      yield* access(2, true);
      const { requestId: id } = yield* request();
      const shown = waiting(yield* page.show(id));
      yield* access(3, false);
      assert.match(yield* page.approve(id, shown.revision), {
        _tag: "Waiting",
        problem: /no longer/,
        findings: null,
      });
    }),
  ),
);

test(
  "an admin grant cannot enable control on a read-only machine",
  liveEffect(() =>
    Effect.gen(function* () {
      const { access, ask } = yield* setup(false);
      yield* access(2, true);
      assert.match(yield* Effect.flip(ask()), {
        _tag: "InvalidAction",
        reason: /Turn on “Control containers”/,
      });
    }),
  ),
);

test(
  "the dashboard refuses protected, managed and scaled services and keeps both failed containers out of clean-up",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, reading, machineId, owner, c } = yield* setup();
      const inventory = reading.inventory;

      const run = () =>
        hub.dashboard.UpdateService(
          { machine: machineId, request: { action: "review", id: c.id } },
          { headers: { cookie: owner } },
        );

      assert(c.update);

      for (const [containers, problem] of [
        [[{ ...c, protected: true }], /FleetFrog needs/],
        [[{ ...c, update: { ...c.update, managedBy: "Arcane" } }], /Arcane/],
        [[c, { ...c, id: "second" }], /one running/],
      ] as const) {
        yield* hub.agent.ReportContainers(
          { reading: { _tag: "Ready", inventory: { ...inventory, containers } } },
          hub.asMachine,
        );
        assert.match(yield* run(), { problem });
      }

      const failed = {
        ...inventory,
        containers: [
          { ...c, state: "exited", replacement: "previous" as const },
          { ...c, id: "new", state: "exited", replacement: "failed" as const },
        ],
      };

      assert.equal(
        cleanupCandidates(failed).some((item) => item.kind === "containers"),
        false,
      );
      yield* hub.agent.ReportContainers(
        { reading: { _tag: "Ready", inventory: failed } },
        hub.asMachine,
      );
      assert.match(
        yield* hub.dashboard.ControlContainers(
          {
            machine: machineId,
            container: c.id,
            action: "start",
            expected: [{ id: c.id, name: c.name, state: "exited" }],
          },
          { headers: { cookie: owner } },
        ),
        { problem: /Finish/ },
      );
    }),
  ),
);

test(
  "an image being held for an update approval stays out of clean-up across agent reports",
  liveEffect(() =>
    Effect.gen(function* () {
      const { access, request, grant, hub, machineId, review, reading } = yield* setup();
      yield* access(2, true);
      yield* request();
      yield* hub.agent.ReportContainers(
        {
          reading: {
            _tag: "Ready",
            inventory: {
              ...reading.inventory,
              images: [{ id: review.target, created: 1, tags: null, size: 40 }],
            },
          },
        },
        hub.asMachine,
      );

      const result = yield* grant.client("ReadContainers", {
        machine: machineId,
        kind: "images",
        status: "unused",
      });

      assert.deepEqual(result.items, []);
    }),
  ),
);
