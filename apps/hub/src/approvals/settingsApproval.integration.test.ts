import { randomUUID } from "node:crypto";

import { DateTime, Effect, Fiber, Stream } from "effect";
import { assert, test } from "ubqtest";

import { TrashId } from "@fleetfrog/protocol/domain/trash";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { cleanupClient } from "../client/testCleanupClient.ts";
import { inDays } from "../testClock.ts";
import { approvalPage, receiptOf, waiting } from "./testApprovals.ts";

const setup = Effect.gen(function* () {
  const client = yield* cleanupClient;
  const { hub, owner, copy, machineId, grant, list, act } = client;

  const allow = (revision: number, settingsWrite: boolean) =>
    hub.rpc(owner, {
      _tag: "Update",
      id: grant.id,
      revision,
      label: "Workshop",
      historyRead: false,
      projects: "all",
      fleetActions: true,
      settingsWrite,
    });

  assert.equal((yield* allow(2, true)).outcome, "Success");

  const trashed = (name: string, days: number) => ({
    id: TrashId.make(randomUUID()),
    originalPath: `/private-path/${name}`,
    identity: copy.identity,
    directoryName: name,
    branch: "main",
    lastCommit: null,
    trashedAt: DateTime.subtract(hub.now, { days }),
    sizeBytes: 5000,
    worktrees: [],
  });

  const report = (...items: ReadonlyArray<ReturnType<typeof trashed>>) =>
    hub.machines
      .recordTrash({ machineId, items })
      .pipe(inDays(-90), Effect.andThen(hub.feed.invalidate));

  const ask = (action: string, area: string, input: Parameters<typeof act>[1], target?: string) =>
    list(area, target).pipe(
      Effect.flatMap(({ revision }) => {
        assert(revision);

        return act(action, input, revision);
      }),
    );

  const emptyAfter = (emptyTrashDays: number) =>
    ask("UpdateAutomation", "automation", { emptyTrashDays, reason: "The disk is full." });

  const events = (tag: string) =>
    hub.sql`select client_label from hub_events where event_json::json->>'_tag'=${tag}`;

  return {
    ...client,
    allow,
    trashed,
    report,
    ask,
    emptyAfter,
    events,
    page: approvalPage(hub, owner),
  };
});

test(
  "emptying the Trash automatically starts only once the person approves the copies that go first",
  liveEffect(() =>
    Effect.gen(function* () {
      const { trashed, report, emptyAfter, events, page, list } = yield* setup;
      const shed = trashed("shed", 40);
      const barn = trashed("barn", 25);
      yield* report(shed, barn, trashed("coop", 2));

      const { requestId } = yield* emptyAfter(30).pipe(Effect.flatMap(receiptOf));
      assert.match((yield* list("automation")).current, { emptyTrashDays: null });

      const shown = waiting(yield* page.show(requestId));
      assert.match(shown, {
        name: "after 30 days",
        machine: null,
        reason: "The disk is full.",
        problem: null,
        findings: {
          _tag: "EmptyTrashAutomatically",
          days: 30,
          was: null,
          now: [{ name: "/private-path/shed", sizeBytes: 5000 }],
          soon: [
            { name: "/private-path/barn", goesAt: DateTime.add(barn.trashedAt, { days: 30 }) },
          ],
          held: [],
          later: 1,
          offline: [],
          repositoriesOff: [],
          changedSinceAsked: false,
        },
      });

      yield* report(shed, trashed("silo", 31));
      const changed = waiting(yield* page.approve(requestId, shown.revision));
      assert.match(changed, {
        findings: { now: [{ name: /shed|silo/ }, { name: /shed|silo/ }], soon: [], later: 0 },
      });
      assert.match((yield* list("automation")).current, { emptyTrashDays: null });

      assert.match(yield* page.approve(requestId, changed.revision), {
        _tag: "Finished",
        batchId: null,
      });
      assert.match((yield* list("automation")).current, { emptyTrashDays: 30 });
      assert.deepEqual(yield* events("AutomationChanged"), [{ client_label: "Workshop" }]);
      assert.match((yield* list("requests")).current, [{ requestId, state: "Done" }]);
    }),
  ),
);

test(
  "a shorter time needs approval and a longer one doesn't, and access is checked again",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, owner, allow, ask, emptyAfter, page, list } = yield* setup;
      const headers = { headers: { cookie: owner } };
      yield* hub.dashboard.UpdateAutomation({ patch: { emptyTrashDays: 30 } }, headers);

      assert.match(yield* emptyAfter(90), { applied: "UpdateAutomation" });
      assert.match((yield* list("automation")).current, { emptyTrashDays: 90 });

      assert.match(
        yield* Effect.flip(
          ask("UpdateAutomation", "automation", { emptyTrashDays: 7, updateAgents: true }),
        ),
        { _tag: "InvalidAction", reason: /on its own/ },
      );

      const { requestId } = yield* emptyAfter(7).pipe(Effect.flatMap(receiptOf));
      const shown = waiting(yield* page.show(requestId));
      assert.match(shown, { problem: null, findings: { days: 7, was: 90 } });

      yield* hub.dashboard.UpdateAutomation({ patch: { emptyTrashDays: 30 } }, headers);
      const shortened = waiting(yield* page.show(requestId));
      assert.match(shortened, { findings: { was: 30, changedSinceAsked: true } });

      yield* allow(3, false);
      const refused = waiting(yield* page.approve(requestId, shown.revision));
      assert.match(refused, { problem: "Workshop no longer has access to do this." });

      yield* allow(4, true);
      yield* hub.dashboard.UpdateAutomation({ patch: { emptyTrashDays: 7 } }, headers);
      assert.match(waiting(yield* page.show(requestId)), {
        problem: "FleetFrog already empties the Trash after 7 days.",
      });
    }),
  ),
);

test(
  "copies on a machine that is offline or has Repositories off are listed, with the machine named",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, machineId, trashed, report, emptyAfter, page } = yield* setup;
      yield* report(trashed("shed", 40), trashed("barn", 25));
      const { requestId } = yield* emptyAfter(30).pipe(Effect.flatMap(receiptOf));
      const ready = waiting(yield* page.show(requestId));

      yield* hub.sql`update machines set has_repositories=false, custom_name='workshop'`;
      yield* hub.feed.invalidate;
      assert.match(waiting(yield* page.show(requestId)), {
        problem: null,
        findings: {
          now: [],
          held: [{ name: "/private-path/shed", machine: "workshop" }],
          soon: [{ name: "/private-path/barn" }],
          later: 0,
          offline: [],
          repositoriesOff: ["workshop"],
        },
      });

      yield* hub.sql`update machines set has_repositories=true, allows_repositories=false`;
      yield* hub.feed.invalidate;
      assert.match(waiting(yield* page.show(requestId)), {
        findings: { now: [], held: [], soon: [], later: 0, repositoriesOff: ["workshop"] },
      });

      yield* hub.sql`update machines set allows_repositories=true, custom_name=null`;
      yield* hub.feed.invalidate;
      assert.equal(waiting(yield* page.show(requestId)).revision, ready.revision);

      yield* report(trashed("coop", 25));
      yield* hub.agents.disconnect(machineId);
      assert.match(waiting(yield* page.show(requestId)), {
        findings: {
          now: [],
          held: [],
          soon: [{ machine: "MacBook Pro" }],
          offline: ["MacBook Pro"],
        },
      });
    }),
  ),
);

test(
  "removing a machine waits for approval, then disconnects it and records who asked",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, machineId, ask, events, commands, page, list } = yield* setup;
      yield* hub.machines.rename({ machineId, customName: "barn" });
      yield* hub.feed.invalidate;

      const { requestId } = yield* ask(
        "RemoveMachine",
        "remove-machine",
        { machineId },
        machineId,
      ).pipe(Effect.flatMap(receiptOf));

      const shown = waiting(yield* page.show(requestId));
      assert.match(shown, {
        name: "barn",
        machine: null,
        problem: null,
        findings: {
          _tag: "RemoveMachine",
          machine: "barn",
          online: true,
          repoFolders: ["/private-path"],
          archiveFolder: "/archive",
          copies: 1,
          repositories: 1,
          changedSinceAsked: false,
        },
      });

      yield* hub.machines.rename({ machineId, customName: "shed" });
      yield* hub.feed.invalidate;
      const renamed = waiting(yield* page.approve(requestId, shown.revision));
      assert.match(renamed, { name: "shed", findings: { changedSinceAsked: true } });
      assert.equal((yield* hub.machines.all).length, 1);

      const disconnected = yield* commands.pipe(Stream.runDrain, Effect.forkScoped);
      assert.match(yield* page.approve(requestId, renamed.revision), {
        _tag: "Finished",
        name: "shed",
        batchId: null,
      });
      yield* Fiber.await(disconnected).pipe(Effect.timeout("5 seconds"));
      assert.deepEqual(yield* hub.machines.all, []);
      assert.deepEqual(yield* events("MachineRemoved"), [{ client_label: "Workshop" }]);
      assert.match((yield* list("requests")).current, [{ requestId, state: "Done" }]);
    }),
  ),
);

test(
  "a machine that's already gone can't be removed again",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, owner, machineId, ask, page } = yield* setup;

      const { requestId } = yield* ask(
        "RemoveMachine",
        "remove-machine",
        { machineId },
        machineId,
      ).pipe(Effect.flatMap(receiptOf));

      yield* hub.dashboard.RemoveMachine({ machineId }, { headers: { cookie: owner } });
      const gone = waiting(yield* page.show(requestId));
      assert.match(gone, { findings: null, problem: "This machine isn't in FleetFrog any more." });
      assert.equal((yield* page.approve(requestId, gone.revision))._tag, "Waiting");
      assert.equal((yield* page.decline(requestId))._tag, "Declined");
    }),
  ),
);
