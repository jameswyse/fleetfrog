import { randomUUID } from "node:crypto";

import { Effect, Fiber, Schema, Stream } from "effect";
import { assert, test } from "ubqtest";

import { TrashId } from "@fleetfrog/protocol/domain/trash";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import {
  batchOf,
  cleanupClient,
  done,
  inspected,
  makeCleanupClient,
  none,
} from "./testCleanupClient.ts";
import { adminClient, checkoutPath, orchard } from "./testFleetClient.ts";

test(
  "archive says where each copy goes and skips only the one that changed",
  liveEffect(() =>
    Effect.gen(function* () {
      const client = yield* cleanupClient;
      const { machineId, copy, sibling, git, report, list, act, finish } = client;
      yield* report(sibling);
      const page = yield* list("archive", orchard);
      assert.match(page.current, [
        {
          path: checkoutPath,
          blocked: null,
          movesTo: "/archive/backend",
          worktrees: [{ from: "/elsewhere/pruning", to: "/archive/pruning" }],
          localWork: {
            stashes: { total: 1, messages: ["Half a trellis"] },
            unpushedBranches: [{ name: "grafting", commits: 3 }],
          },
        },
        { path: sibling.path, movesTo: "/archive/shed" },
      ]);
      assert(page.revision);

      yield* report({
        ...sibling,
        status: { _tag: "Read", git: { ...git, untracked: { items: ["new-gate"], total: 1 } } },
      });

      const copies = [copy, sibling].map(({ path }) => ({ machineId, path }));
      const started = yield* act("Archive", { target: orchard, copies }, page.revision);
      assert.deepEqual(yield* finish(done), {
        _tag: "Archive",
        path: checkoutPath,
      });
      assert.match((yield* batchOf(client, started)).current, {
        runs: [
          { path: checkoutPath, state: { outcome: { _tag: "Succeeded" } } },
          {
            path: sibling.path,
            state: { outcome: { _tag: "Skipped", reason: { _tag: "ChangedSinceInspection" } } },
          },
        ],
      });
    }),
  ),
);

test(
  "archive names the clones it breaks, and how to keep them working",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, list, act, next, finish, machineId } = yield* makeCleanupClient({
        findsBorrowingClones: true,
      });

      const copies = [{ machineId, path: checkoutPath }];

      const archivePage = Effect.fnUntraced(function* (
        target: string,
        ...items: ReadonlyArray<string>
      ) {
        const listing = yield* list("archive", target).pipe(Effect.forkChild);
        const command = yield* next("Inspect");
        assert.match(command, { path: checkoutPath, borrowingClones: true });

        yield* hub.agent.ReportInspection(
          {
            requestId: command.requestId,
            result: { _tag: "BorrowingClones", clones: { items, total: items.length } },
          },
          hub.asMachine,
        );

        return yield* Fiber.join(listing);
      });

      const plain = yield* archivePage(orchard);
      assert(!JSON.stringify(plain).includes("borrowingClones"));

      for (const target of ["all", machineId]) {
        assert.contains(JSON.stringify(yield* archivePage(target, "/src/shed")), "/src/shed");
      }

      const warned = yield* archivePage(orchard, "/src/shed");
      assert.match(warned.current, [
        { path: checkoutPath, blocked: null, borrowingClones: { items: ["/src/shed"], total: 1 } },
      ]);
      assert.contains(JSON.stringify(warned.help), "break until you unarchive it");
      assert.contains(JSON.stringify(warned.help), "do this before the copy moves");
      assert(warned.revision);

      yield* act("Archive", { target: orchard, copies }, warned.revision);
      assert.deepEqual(yield* finish(done), { _tag: "Archive", path: checkoutPath });
    }),
  ),
);

test(
  "a machine that doesn't say which clones borrow history doesn't stop an archive",
  liveEffect(() =>
    Effect.gen(function* () {
      const { list, act, next, finish, machineId } = yield* makeCleanupClient({
        findsBorrowingClones: true,
      });

      const listing = yield* list("archive", orchard).pipe(Effect.forkChild);
      yield* next("Inspect");
      const page = yield* Fiber.join(listing);
      assert.contains(JSON.stringify(page.help), "Inspect a copy to find out");
      assert(page.revision);

      const copies = [{ machineId, path: checkoutPath }];
      yield* act("Archive", { target: orchard, copies }, page.revision);
      assert.deepEqual(yield* finish(done), { _tag: "Archive", path: checkoutPath });
    }),
  ),
);

test(
  "archive refuses copies outside the review and machines that can't archive",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, machineId, copy, sibling, report, act, list, review } = yield* cleanupClient;
      const revision = yield* review("archive", "all");
      const chosen = { machineId, path: checkoutPath };
      yield* report(sibling);

      for (const copies of [[chosen, chosen], [{ machineId, path: sibling.path }]]) {
        assert.match(yield* Effect.flip(act("Archive", { target: "all", copies }, revision)), {
          _tag: "InvalidAction",
          reason: "Choose each item once from the list you reviewed.",
        });
      }

      yield* report({ ...copy, status: { _tag: "Failed", message: "Unreadable" } });
      assert.match((yield* list("archive", machineId)).current, [
        { path: checkoutPath, worktrees: null, localWork: null },
        { path: sibling.path },
      ]);

      yield* hub.machines.setArchiveFolder({ machineId, folder: null });
      yield* hub.feed.invalidate;
      const input = { target: "all", copies: [chosen] };
      assert.equal((yield* Effect.flip(act("Archive", input, revision)))._tag, "ActionChanged");
      const blocked = yield* Effect.flip(act("Archive", input, yield* review("archive", "all")));
      assert(blocked._tag === "InvalidAction" && blocked.unavailable);
      assert.contains(blocked.reason, "has no Archive folder");
    }),
  ),
);

test(
  "archive and unarchive follow a linked repo folder and keep its subfolders",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, machineId, setRoots, copy, list } = yield* cleanupClient;
      yield* setRoots(["/default", "/projects"]);
      const originalPath = "/volume/team/backend";
      const path = "/storage/team/backend";
      yield* hub.agent.Report(
        {
          report: {
            _tag: "Discovery",
            roots: [
              { path: "/projects", resolvedPath: "/volume", status: "Folder" },
              { path: "/archive", resolvedPath: "/storage", status: "Folder" },
            ],
            checkouts: [{ ...copy, path: originalPath }],
            completedAt: hub.now,
          },
        },
        hub.asMachine,
      );
      yield* hub.feed.invalidate;
      assert.match((yield* list("folders", machineId)).current, {
        folders: [{ copiesOnlyHere: 0 }, { copiesOnlyHere: 1 }],
      });
      assert.match((yield* list("archive", machineId)).current, [{ movesTo: path }]);
      yield* hub.checkouts.replace({
        machineId,
        checkouts: [
          { ...copy, path, placement: { _tag: "Archive", originalPath, archivedAt: hub.now } },
        ],
      });
      yield* hub.feed.invalidate;
      assert.match((yield* list("unarchive", machineId)).current, [{ movesTo: originalPath }]);
    }),
  ),
);

test(
  "an ignored Archive folder cannot keep a copy in the next scan",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, machineId, setRoots, copy, list } = yield* cleanupClient;
      yield* setRoots(["/volume/a", "/volume/b"]);
      yield* hub.agent.Report(
        {
          report: {
            _tag: "Discovery",
            roots: [{ path: "/archive", resolvedPath: "/volume", status: "Folder" }],
            checkouts: [{ ...copy, path: "/volume/a/backend" }],
            completedAt: hub.now,
          },
        },
        hub.asMachine,
      );
      yield* hub.feed.invalidate;
      assert.match((yield* list("folders", machineId)).current, {
        folders: [{ copiesOnlyHere: 1 }, { copiesOnlyHere: 0 }],
      });
    }),
  ),
);

test(
  "unarchive puts a copy back in its repository folder",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, machineId, copy, list, act, finish } = yield* cleanupClient;
      const path = "/archive/backend";
      yield* hub.checkouts.replace({
        machineId,
        checkouts: [
          {
            ...copy,
            path,
            placement: { _tag: "Archive", originalPath: checkoutPath, archivedAt: hub.now },
          },
        ],
      });
      yield* hub.feed.invalidate;
      const page = yield* list("unarchive", machineId);
      assert.match(page.current, [{ path, blocked: null, movesTo: checkoutPath }]);
      assert(page.revision);
      yield* act("Unarchive", { target: machineId, copies: [{ machineId, path }] }, page.revision);
      assert.deepEqual(yield* finish(done), {
        _tag: "Unarchive",
        path,
      });
    }),
  ),
);

test(
  "trash names what moves, keeps the caches and sends the inspected fingerprint",
  liveEffect(() =>
    Effect.gen(function* () {
      const client = yield* cleanupClient;
      const { list, act, inspect, finish } = client;
      assert(inspected._tag === "Inspected");

      const inspectionId = yield* inspect({
        _tag: "Inspected",
        inspection: { ...inspected.inspection, cacheDeletionFingerprint: "caches:machine-secret" },
      });

      const page = yield* list("trash", inspectionId);

      for (const reply of [
        page,
        yield* list("inspection", inspectionId),
        yield* list("delete-copy", inspectionId),
      ]) {
        assert(!JSON.stringify(reply).includes("machine-secret"));
      }

      assert.match(page.current, {
        path: checkoutPath,
        blocked: null,
        nothingUnique: false,
        unpushedBranches: [{ name: "grafting", commits: 3 }],
        stashes: { total: 1, messages: ["Half a trellis"] },
        ignored: { items: [{ path: ".env" }], total: 1 },
        caches: [{ path: "node_modules", sizeBytes: 4000 }],
        linkedWorktrees: [{ path: "/elsewhere/pruning", branch: "pruning" }],
        deletedForGoodAfterDays: null,
      });
      assert(page.revision);
      const started = yield* act("Trash", { inspectionId }, page.revision);

      for (const help of [page.help, started.help]) {
        assert.contains(help ?? "", "until someone empties the Trash");
      }

      assert.contains(started.help ?? "", "holds its space, caches included");
      assert.deepEqual(yield* finish(done), {
        _tag: "Trash",
        path: checkoutPath,
        fingerprint: "machine-secret",
        removeCaches: false,
      });
    }),
  ),
);

test(
  "a stale inspection reaches the machine, which refuses it and says to inspect again",
  liveEffect(() =>
    Effect.gen(function* () {
      const client = yield* cleanupClient;
      const { git, copy, report, act, inspect, review, finish } = client;
      const inspectionId = yield* inspect(inspected);
      const revision = yield* review("trash", inspectionId);
      yield* report({
        ...copy,
        status: { _tag: "Read", git: { ...git, stashes: none, worktrees: [] } },
      });
      const started = yield* act("Trash", { inspectionId }, revision);
      assert.match(yield* finish({ _tag: "Skipped", reason: { _tag: "ChangedSinceInspection" } }), {
        _tag: "Trash",
        fingerprint: "machine-secret",
      });
      assert.contains((yield* batchOf(client, started)).help ?? "", "was left alone");
      assert.contains((yield* batchOf(client, started)).help ?? "", "Inspect it again");
    }),
  ),
);

test(
  "trash waits for a scan that can name every stash and linked worktree",
  liveEffect(() =>
    Effect.gen(function* () {
      const { copy, git, report, list, inspect } = yield* cleanupClient;
      const inspectionId = yield* inspect(inspected);

      for (const missing of [{ worktrees: [] }, { stashes: none }]) {
        yield* report({ ...copy, status: { _tag: "Read", git: { ...git, ...missing } } });
        const failure = yield* Effect.flip(list("trash", inspectionId));
        assert(failure._tag === "InvalidAction");
        assert.contains(failure.reason, "then inspect the copy again");
      }

      yield* report(copy);
      assert.match((yield* list("trash", inspectionId)).current, { blocked: null });
    }),
  ),
);

test(
  "an inspection can't move another repo's copy that has taken the same path",
  liveEffect(() =>
    Effect.gen(function* () {
      const { copy, report, list, act, inspect, review } = yield* cleanupClient;
      const inspectionId = yield* inspect(inspected);
      const revision = yield* review("trash", inspectionId);
      yield* report({
        ...copy,
        identity: { _tag: "Remote", host: "example.test", path: "orchard-fork" },
      });
      assert.equal(
        (yield* Effect.flip(act("Trash", { inspectionId }, revision)))._tag,
        "ActionChanged",
      );
      const failure = yield* Effect.flip(list("trash", inspectionId));
      assert(failure._tag === "InvalidAction");
      assert.contains(failure.reason, "Inspect it again");
    }),
  ),
);

test(
  "a new Trash deadline needs another look before anything moves",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, owner, list, act, inspect, review } = yield* cleanupClient;
      const inspectionId = yield* inspect(inspected);
      const revision = yield* review("trash", inspectionId);
      yield* hub.dashboard.UpdateAutomation(
        { patch: { emptyTrashDays: 7 } },
        { headers: { cookie: owner } },
      );
      yield* hub.feed.invalidate;
      assert.equal(
        (yield* Effect.flip(act("Trash", { inspectionId }, revision)))._tag,
        "ActionChanged",
      );
      const page = yield* list("trash", inspectionId);
      assert.match(page.current, { deletedForGoodAfterDays: 7 });
      assert(page.revision);
      const { help } = yield* act("Trash", { inspectionId }, page.revision);
      assert.contains(help ?? "", "deletes it for good after 7 days");
    }),
  ),
);

test(
  "trash needs a finished inspection of a main copy by the same client",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, owner, list, inspect, access } = yield* cleanupClient;
      const failed = yield* inspect({ _tag: "Failed", message: "Git can't read this repository." });
      const inspectionId = yield* inspect(inspected);
      const other = yield* hub.grant(owner, "read");
      yield* hub.rpc(owner, {
        _tag: "Update",
        id: other.id,
        revision: 1,
        label: "Other",
        historyRead: false,
        projects: "all",
        fleetActions: true,
      });

      const refusals = [
        list("trash"),
        list("trash", failed),
        list("trash", randomUUID()),
        other.client("Actions", { area: "trash", target: inspectionId }),
      ];

      for (const refusal of refusals) {
        assert.equal((yield* Effect.flip(refusal))._tag, "InvalidAction");
      }

      const { revision } = yield* list("trash", inspectionId);
      assert(revision);
      yield* access(2, false);
      assert.equal((yield* Effect.flip(list("trash", inspectionId)))._tag, "Denied");
    }),
  ),
);

test(
  "a machine that doesn't allow cleanup blocks every move",
  liveEffect(() =>
    Effect.gen(function* () {
      const { machineId, list, act } = yield* adminClient({ allowedTiers: ["git"] });
      const page = yield* list("archive", "all");
      assert(page.revision);

      const failure = yield* Effect.flip(
        act(
          "Archive",
          { target: "all", copies: [{ machineId, path: checkoutPath }] },
          page.revision,
        ),
      );

      assert(failure._tag === "InvalidAction" && failure.unavailable);
      assert.contains(failure.reason, "“Clean up repos and package caches” is turned off");
    }),
  ),
);

test(
  "restore puts back chosen copies and stashes and says how long each is kept",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, machineId, copy, list, act, commands } = yield* cleanupClient;
      const id = TrashId.make(randomUUID());
      yield* hub.agent.Report(
        {
          report: {
            _tag: "Trash",
            items: [
              {
                id,
                originalPath: "/private-path/barn",
                identity: copy.identity,
                directoryName: "barn",
                branch: "main",
                lastCommit: null,
                trashedAt: hub.now,
                sizeBytes: 5000,
                worktrees: [],
              },
            ],
          },
        },
        hub.asMachine,
      );
      yield* hub.feed.invalidate;
      const page = yield* list("restore", orchard);

      const Items = Schema.Array(
        Schema.Struct({
          name: Schema.String,
          item: Schema.JsonObject,
          keptUntil: Schema.NullOr(Schema.String),
        }),
      );

      const listed = yield* Schema.decodeUnknownEffect(Items)(page.current);
      assert.deepEqual(
        new Map(listed.map(({ name, keptUntil }) => [name, keptUntil])),
        new Map([
          ["/private-path/barn", null],
          ["Old fence", null],
        ]),
      );
      assert(page.revision);
      const items = listed.map(({ item }) => ({ machineId, item }));
      const started = yield* act("Restore", { target: orchard, items }, page.revision);

      const sent = yield* commands.pipe(
        Stream.filter((command) => command._tag === "RunAction"),
        Stream.take(2),
        Stream.runCollect,
      );

      const requests = new Set(sent.map(({ request }) => JSON.stringify(request)));
      const stash = { _tag: "Stash", path: checkoutPath, ref: "refs/fleetfrog/stashes/c3" };

      for (const target of [{ _tag: "Checkout", id }, stash]) {
        assert(requests.has(JSON.stringify({ _tag: "Restore", target })));
      }

      const { current } = yield* batchOf({ list }, started);

      const Runs = Schema.Struct({
        runs: Schema.Array(Schema.Struct({ item: Schema.JsonObject })),
      });

      const { runs } = yield* Schema.decodeUnknownEffect(Runs)(current);
      assert.deepEqual(new Set(runs.map(({ item }) => item._tag)), new Set(["Checkout", "Stash"]));
    }),
  ),
);

test(
  "forget takes only an unavailable copy off the list",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, machineId, sibling, report, list, act, review } = yield* cleanupClient;
      yield* report(sibling);

      const unplug = hub.checkouts
        .apply({ machineId, changed: [], removedPaths: [], unavailablePaths: [checkoutPath] })
        .pipe(Effect.andThen(hub.feed.invalidate));

      yield* unplug;
      const page = yield* list("forget", machineId);
      assert.match(page.current, { copies: [{ path: checkoutPath, repositoryKey: orchard }] });
      assert(page.revision);
      assert.equal(
        (yield* Effect.flip(act("ForgetCopy", { machineId, path: sibling.path }, page.revision)))
          ._tag,
        "InvalidAction",
      );
      yield* act("ForgetCopy", { machineId, path: checkoutPath }, page.revision);
      assert.match((yield* list("forget", machineId)).current, { copies: [] });
      assert.deepEqual([...(yield* hub.checkouts.onMachine(machineId)).keys()], [sibling.path]);
      assert.equal(
        (yield* Effect.flip(
          act("ForgetCopy", { machineId, path: checkoutPath }, yield* review("forget", machineId)),
        ))._tag,
        "InvalidAction",
      );
    }),
  ),
);
