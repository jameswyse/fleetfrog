import { randomUUID } from "node:crypto";

import { Effect, Fiber } from "effect";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { cleanupClient, done, inspected } from "./testCleanupClient.ts";
import { checkoutPath } from "./testFleetClient.ts";

test(
  "the client reviews files and can restore only a completed archive on the same share",
  liveEffect(() =>
    Effect.gen(function* () {
      const { machineId, hub, inspect, list, act, next, finish } = yield* cleanupClient;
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
    }),
  ),
);
