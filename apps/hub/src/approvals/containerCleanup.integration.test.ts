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
        reason: /Turn on “Clean up containers”/,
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

test(
  "a partial deletion names the confirmed and remaining containers in the approval and requests",
  liveEffect(() =>
    Effect.gen(function* () {
      const { access, page, grant, hub, machineId, next, list, items } = yield* setup();
      yield* access(2, true);
      const stopped = items.filter((i) => i.kind === "containers");
      const [first, second] = stopped;
      assert(first && second);

      const { requestId: id } = yield* receiptOf(
        yield* grant.client("RequestDockerCleanup", {
          machine: machineId,
          kind: "containers",
          ids: [first.id, second.id],
        }),
      );

      const shown = waiting(yield* page.show(id));
      const running = yield* page.approve(id, shown.revision).pipe(Effect.forkScoped);
      const command = yield* next("CleanContainers").pipe(Effect.timeout("5 seconds"));
      const problem = "Docker refused the second container.";
      yield* hub.agent.ReportContainerControl(
        { requestId: command.requestId, result: { changed: [first.name], problem } },
        hub.asMachine,
      );
      const finished = yield* Fiber.join(running);
      const cleanup = { deleted: [first.name], notDeleted: [second.name], unknown: [], problem };
      assert.match(finished, { _tag: "Finished", done: 1, kept: 1, cleanup });
      assert.deepEqual(yield* page.show(id), finished);
      assert.match((yield* list("requests", id)).current, [{ state: "Partial", cleanup }]);
      yield* access(3, false);
      assert.equal((yield* Effect.flip(list("requests", id)))._tag, "InvalidAction");
    }),
  ),
);

test(
  "an approved clean-up with no saved reply leaves the selection unconfirmed",
  liveEffect(() =>
    Effect.gen(function* () {
      const { access, ask, page, hub, list, volume, next } = yield* setup();
      yield* access(2, true);
      const { requestId: id } = yield* receiptOf(yield* ask());
      const shown = waiting(yield* page.show(id));
      const running = yield* page.approve(id, shown.revision).pipe(Effect.forkScoped);
      const command = yield* next("CleanContainers").pipe(Effect.timeout("5 seconds"));
      yield* hub.agent.ReportContainerControl(
        {
          requestId: command.requestId,
          result: {
            changed: [],
            unconfirmed: 1,
            problem: "No confirmation.",
          },
        },
        hub.asMachine,
      );
      const cleanup = { deleted: [], notDeleted: [], unknown: [volume.name] };
      assert.match(yield* Fiber.join(running), { _tag: "Finished", kept: 0, cleanup });
      assert.match((yield* list("requests", id)).current, [{ state: "Unknown", cleanup }]);
      yield* hub.sql`update approval_requests set cleanup_result=null,decided_at=now()-interval '3 minutes' where id=${id}`;
      assert.match((yield* list("requests", id)).current, [{ state: "Unknown", cleanup }]);
      assert.match(yield* page.show(id), { _tag: "Finished", cleanup });
    }),
  ),
);

test(
  "an image reserved for recovery leaves both the unused list and a pending approval",
  liveEffect(() =>
    Effect.gen(function* () {
      const { access, page, grant, hub, machineId, items, reading, owner } = yield* setup();
      yield* access(2, true);
      const image = items.find((item) => item.kind === "images");
      assert(image);

      const ask = () =>
        grant.client("RequestDockerCleanup", {
          machine: machineId,
          kind: "images",
          ids: [image.id],
        });

      const { requestId } = yield* receiptOf(yield* ask());
      const review = waiting(yield* page.show(requestId));
      const { inventory } = reading;
      yield* hub.agent.ReportContainers(
        {
          reading: {
            _tag: "Ready",
            inventory: {
              ...inventory,
              images: inventory.images.map((row) =>
                row.id === image.id ? { ...row, held: true } : row,
              ),
            },
          },
        },
        hub.asMachine,
      );

      const unused = yield* grant.client("ReadContainers", {
        machine: machineId,
        kind: "images",
        status: "unused",
      });

      assert.deepEqual(unused.items, []);
      assert.match(yield* page.approve(requestId, review.revision), {
        _tag: "Waiting",
        problem: /changed/,
      });
      assert.equal((yield* Effect.flip(ask()))._tag, "InvalidAction");
      assert.match(
        yield* hub.dashboard.CleanContainers(
          { machine: machineId, items: [image] },
          { headers: { cookie: owner } },
        ),
        { problem: /changed/, changed: [] },
      );
    }),
  ),
);
