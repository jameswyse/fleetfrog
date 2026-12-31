import { randomUUID } from "node:crypto";

import { Effect, Fiber } from "effect";
import { assert, test } from "ubqtest";

import { TrashId } from "@fleetfrog/protocol/domain/trash";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { archiveEntries } from "../agents/sharedArchives.ts";
import { approvalPage, receiptOf, waiting } from "../approvals/testApprovals.ts";
import { cleanupClient, done, inspected } from "./testCleanupClient.ts";
import { checkoutPath } from "./testFleetClient.ts";

test(
  "the client reviews files and can restore only a completed archive on the same share",
  liveEffect(() =>
    Effect.gen(function* () {
      const { machineId, hub, owner, inspect, list, act, next, finish } = yield* cleanupClient;
      const inspectionId = yield* inspect(inspected);
      const share = randomUUID();

      const review = {
        fingerprint: "a".repeat(64),
        beforeBytes: 100,
        keptBytes: 45,
        files: 3,
        kept: [".env"],
        excluded: ["node_modules"],
      };

      const pending = yield* list("share-archive", inspectionId).pipe(Effect.forkChild);
      const command = yield* next("Inspect");
      assert.equal(command.path, checkoutPath);
      assert.equal(command.sharedArchive, true);
      yield* hub.agent.ReportInspection(
        { requestId: command.requestId, result: { _tag: "SharedArchive", share, review } },
        hub.asMachine,
      );
      const page = yield* Fiber.join(pending);
      assert(page.revision);
      assert.match(page.current, [{ inspectionId, kept: [".env"], excluded: ["node_modules"] }]);
      yield* act("ShareArchive", { inspectionId }, page.revision);

      const record = {
        id: randomUUID(),
        originalPath: checkoutPath,
        archivedAt: hub.now,
        share,
        review,
        filesHash: "b".repeat(64),
        bundleHash: "c".repeat(64),
        storedBytes: 72,
      };

      const { runId, request } = yield* next("RunAction");
      assert.deepEqual(request, {
        _tag: "ShareArchive",
        path: checkoutPath,
        fingerprint: review.fingerprint,
      });
      assert.equal(
        yield* hub.agent.RegisterArchive(
          { runId, record: { ...record, originalPath: "/different" } },
          hub.asMachine,
        ),
        false,
      );
      assert.equal(yield* hub.agent.RegisterArchive({ runId, record }, hub.asMachine), true);
      assert.equal((yield* hub.feed.current("admin")).sharedArchiveCount, 1);
      assert.equal((yield* hub.feed.current("user")).sharedArchiveCount, undefined);
      assert.equal(
        yield* hub.agent.RegisterArchive(
          { runId, record: { ...record, id: randomUUID() } },
          hub.asMachine,
        ),
        false,
      );
      yield* hub.agent.ReportAction(
        {
          runId,
          update: {
            _tag: "Finished",
            outcome: { _tag: "Succeeded", result: { _tag: "SharedArchived", record } },
            output: [],
          },
        },
        hub.asMachine,
      );
      yield* hub.checkouts.apply({ machineId, changed: [], removedPaths: [checkoutPath] });
      yield* hub.feed.invalidate;

      const disconnected = yield* list("restore-archive", machineId).pipe(
        Effect.flip,
        Effect.forkChild,
      );

      const other = yield* next("Inspect");
      yield* hub.agent.ReportInspection(
        {
          requestId: other.requestId,
          result: { _tag: "SharedArchive", share: randomUUID(), review: null },
        },
        hub.asMachine,
      );
      assert.match(yield* Fiber.join(disconnected), {
        _tag: "InvalidAction",
        reason: "The shared archive is offline. Mount the same folder on every machine.",
      });

      const restore = yield* list("restore-archive", machineId).pipe(Effect.forkChild);
      const check = yield* next("Inspect");
      assert.equal(check.path, "");
      yield* hub.agent.ReportInspection(
        { requestId: check.requestId, result: { _tag: "SharedArchive", share, review: null } },
        hub.asMachine,
      );
      const choices = yield* Fiber.join(restore);
      assert(choices.revision);
      assert.match(choices.current, [{ id: record.id, path: checkoutPath }]);

      const changed = yield* Effect.flip(
        act("RestoreArchive", { target: machineId, id: randomUUID() }, choices.revision),
      );

      assert.equal(changed._tag, "ActionChanged");
      const destination = checkoutPath + "-restored";
      yield* act(
        "RestoreArchive",
        { target: machineId, id: record.id, path: destination },
        choices.revision,
      );
      assert.match(yield* finish(done), {
        _tag: "RestoreArchive",
        path: destination,
        record: { id: record.id, filesHash: record.filesHash },
      });

      const deletion = yield* list("delete-archive", machineId).pipe(Effect.forkChild);
      const read = yield* next("Inspect");
      yield* hub.agent.ReportInspection(
        { requestId: read.requestId, result: { _tag: "SharedArchive", share, review: null } },
        hub.asMachine,
      );
      const saved = yield* Fiber.join(deletion);
      assert(saved.revision);
      assert.match(saved.current, [{ id: record.id, storedBytes: 72, matchingIds: [] }]);

      const ask = act(
        "DeleteArchive",
        { target: machineId, ids: [record.id] },
        saved.revision,
      ).pipe(Effect.flatMap(receiptOf));

      const approval = approvalPage(hub, owner);
      const first = yield* ask;
      const shown = waiting(yield* approval.show(first.requestId));
      assert.match(shown.findings, {
        _tag: "DeleteArchive",
        items: [{ path: checkoutPath, matchingCopy: false }],
      });
      yield* approval.decline(first.requestId);
      const second = yield* ask;
      assert.notEqual(second.requestId, first.requestId);
      const again = waiting(yield* approval.show(second.requestId));
      const id = TrashId.make(randomUUID());
      yield* hub.machines.recordTrash({
        machineId,
        items: [
          {
            id,
            originalPath: checkoutPath,
            identity: { _tag: "RootCommit", sha: "0123456789abcdef" },
            directoryName: "pear",
            branch: "main",
            lastCommit: null,
            trashedAt: hub.now,
            sizeBytes: 100,
            worktrees: [],
          },
        ],
      });
      yield* hub.feed.invalidate;
      yield* hub.dashboard.StartBatch(
        {
          request: {
            _tag: "Targeted",
            runs: [{ machineId, request: { _tag: "Purge", target: { _tag: "Checkout", id } } }],
          },
        },
        { headers: { cookie: owner } },
      );
      yield* approval.approve(second.requestId, again.revision);

      const blocked =
        yield* hub.sql`select status from action_runs where request_json::json ->> '_tag' = 'DeleteArchive'`;

      assert.deepEqual(blocked, [{ status: "Failed" }]);
      assert.match(yield* finish(done), { _tag: "Purge" });
      const afterPurge = yield* ask;
      const approved = waiting(yield* approval.show(afterPurge.requestId));
      yield* approval.approve(afterPurge.requestId, approved.revision);
      const removal = yield* next("RunAction");
      assert.match(removal.request, { _tag: "DeleteArchive", record: { id: record.id } });
      assert.match(yield* archiveEntries(hub.sql), [{ record: { id: record.id }, deleting: true }]);
      assert.equal(yield* hub.agent.BeginArchiveDeletion({ runId }, hub.asMachine), false);
      assert.equal(
        yield* hub.agent.BeginArchiveDeletion({ runId: removal.runId }, hub.asMachine),
        true,
      );
      yield* hub.agent.ReportAction(
        {
          runId: removal.runId,
          update: {
            _tag: "Finished",
            outcome: { _tag: "Failed", message: "Share disconnected" },
            output: [],
          },
        },
        hub.asMachine,
      );

      const refresh = Effect.fnUntraced(function* (action: "restore-archive" | "delete-archive") {
        const listing = yield* list(action, machineId).pipe(Effect.forkChild);
        const inspection = yield* next("Inspect");

        yield* hub.agent.ReportInspection(
          {
            requestId: inspection.requestId,
            result: { _tag: "SharedArchive", share, review: null },
          },
          hub.asMachine,
        );

        return yield* Fiber.join(listing);
      });

      assert.match(yield* Effect.flip(refresh("restore-archive")), {
        _tag: "InvalidAction",
        reason: "No saved copies are available on this share.",
      });
      const incomplete = yield* refresh("delete-archive");
      assert.match(incomplete.current, [{ id: record.id, deleting: true }]);
      assert(incomplete.revision);

      const retry = yield* act(
        "DeleteArchive",
        { target: machineId, ids: [record.id] },
        incomplete.revision,
      ).pipe(Effect.flatMap(receiptOf));

      const retryPage = waiting(yield* approval.show(retry.requestId));
      yield* approval.approve(retry.requestId, retryPage.revision);
      const resumed = yield* next("RunAction");
      assert.equal(
        yield* hub.agent.BeginArchiveDeletion({ runId: resumed.runId }, hub.asMachine),
        true,
      );
      yield* hub.agent.ReportAction(
        {
          runId: resumed.runId,
          update: {
            _tag: "Finished",
            outcome: { _tag: "Succeeded", result: { _tag: "ArchiveDeleted", alreadyGone: false } },
            output: [],
          },
        },
        hub.asMachine,
      );
      assert.equal((yield* hub.feed.current("admin")).sharedArchiveCount, undefined);
    }),
  ),
);
