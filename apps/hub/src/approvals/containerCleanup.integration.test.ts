import { Effect, Fiber } from "effect";
import { assert, test } from "ubqtest";

import { cleanupCandidates } from "@fleetfrog/protocol/domain/containerCleanup";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { adminClient } from "../client/testFleetClient.ts";
import { demoContainers } from "../demo/demoContainers.ts";
import { approvalPage, receiptOf, waiting } from "./testApprovals.ts";

const setup = Effect.fnUntraced(function* (allowed = true) {
  const client = yield* adminClient({
    reportsContainers: true,
    controlsContainers: true,
    cleansContainers: true,
    allowedTiers: allowed
      ? ["containers", "container-control", "container-cleanup"]
      : ["containers", "container-control"],
  });

  const { hub, owner, grant, machineId } = client;

  const access = (revision: number, containerCleanup: boolean) =>
    hub.rpc(owner, {
      _tag: "Update",
      id: grant.id,
      revision,
      label: "Workshop",
      historyRead: false,
      projects: "all",
      containersRead: true,
      containerControl: true,
      containerCleanup,
    });

  const reading = demoContainers("studio", hub.now);
  assert(reading._tag === "Ready");
  yield* hub.agent.ReportContainers({ reading }, hub.asMachine);
  const items = cleanupCandidates(reading.inventory);
  const volume = items.find((i) => i.kind === "volumes");
  assert(volume);

  const ask = () =>
    grant.client("RequestDockerCleanup", { machine: machineId, kind: "volumes", ids: [volume.id] });

  return { ...client, access, reading, items, volume, ask, page: approvalPage(hub, owner) };
});

test(
  "deletion needs separate access on the machine even when a client has both grants",
  liveEffect(() =>
    Effect.gen(function* () {
      const { access, ask } = yield* setup(false);
      assert.equal((yield* access(2, true)).outcome, "Success");
      assert.match(yield* Effect.flip(ask()), {
        _tag: "InvalidAction",
        reason: /Allow container clean-up/,
      });
    }),
  ),
);

test(
  "only the person can approve one volume and a saved decision never runs again",
  liveEffect(() =>
    Effect.gen(function* () {
      const { access, ask, page, volume, grant, hub, machineId, next, list } = yield* setup();
      assert.equal((yield* access(2, false)).outcome, "Success");
      assert.equal((yield* Effect.flip(ask()))._tag, "Denied");
      assert.equal((yield* access(3, true)).outcome, "Success");
      assert.equal(
        (yield* Effect.flip(
          grant.client("RequestDockerCleanup", {
            machine: machineId,
            kind: "volumes",
            ids: [volume.id, "second"],
          }),
        ))._tag,
        "InvalidAction",
      );
      const { requestId: id } = yield* receiptOf(yield* ask());
      const shown = waiting(yield* page.show(id));
      assert.match(shown, {
        action: "CleanContainers",
        problem: null,
        findings: { _tag: "CleanContainers", items: [volume] },
      });
      assert.equal((yield* page.approve(id, "stale"))._tag, "Waiting");
      const approve = () => page.approve(id, shown.revision);
      const running = yield* approve().pipe(Effect.forkScoped);
      const command = yield* next("CleanContainers").pipe(Effect.timeout("5 seconds"));
      assert.deepEqual(command.items, [volume]);
      assert.equal((yield* approve())._tag, "Running");
      yield* hub.agent.ReportContainerControl(
        { requestId: command.requestId, result: { changed: [volume.name], problem: null } },
        hub.asMachine,
      );
      const done = yield* Fiber.join(running);
      assert.match(done, { _tag: "Finished", done: 1, kept: 0, outcome: null });
      assert.deepEqual(yield* approve(), done);
      assert.match((yield* list("requests", id)).current, [{ requestId: id, state: "Done" }]);
    }),
  ),
);

test(
  "a replacement volume and a revoked grant both invalidate the review",
  liveEffect(() =>
    Effect.gen(function* () {
      const { access, ask, page, reading, hub } = yield* setup();
      yield* access(2, true);
      const { requestId: id } = yield* receiptOf(yield* ask());
      const shown = waiting(yield* page.show(id));
      const inventory = reading.inventory;
      yield* hub.agent.ReportContainers(
        {
          reading: {
            _tag: "Ready",
            inventory: {
              ...inventory,
              volumes: inventory.volumes.map((v) => ({ ...v, createdAt: "2026-12-02T00:00:00Z" })),
            },
          },
        },
        hub.asMachine,
      );
      assert.match(yield* page.approve(id, shown.revision), {
        _tag: "Waiting",
        problem: /changed/,
      });
      const replacement = yield* receiptOf(yield* ask());
      assert(replacement.requestId !== id);
      assert.match(yield* page.show(id), { _tag: "Waiting", problem: /changed/ });
      yield* hub.agent.ReportContainers({ reading }, hub.asMachine);
      yield* access(3, false);
      assert.match(yield* page.approve(id, shown.revision), {
        _tag: "Waiting",
        findings: null,
        problem: /access/,
      });
    }),
  ),
);

test(
  "dashboard rejects protected containers, duplicates and bulk volume deletion",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, owner, machineId, items, volume, reading } = yield* setup();
      const [one] = items;
      assert(one);

      const run = (selection: [typeof one, ...(typeof one)[]]) =>
        hub.dashboard.CleanContainers(
          { machine: machineId, items: selection },
          { headers: { cookie: owner } },
        );

      for (const selection of [
        [one, one],
        [one, volume],
      ] as const) {
        assert.match(yield* run([...selection]), { changed: [], problem: /changed/ });
      }

      const inventory = reading.inventory;
      yield* hub.agent.ReportContainers(
        {
          reading: {
            _tag: "Ready",
            inventory: {
              ...inventory,
              containers: inventory.containers.map((c) =>
                c.id === one.id ? { ...c, protected: true } : c,
              ),
            },
          },
        },
        hub.asMachine,
      );
      assert.match(yield* run([one]), { changed: [], problem: /FleetFrog needs/ });
    }),
  ),
);
