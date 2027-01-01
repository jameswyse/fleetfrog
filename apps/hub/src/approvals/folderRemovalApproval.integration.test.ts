import { DateTime, Effect, Fiber, Option, Stream } from "effect";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { cleanupClient, foundNames, inspected, none } from "../client/testCleanupClient.ts";
import { checkoutPath, orchard } from "../client/testFleetClient.ts";
import { approvalPage, receiptOf, waiting } from "./testApprovals.ts";

import type { ApprovalFindings } from "@fleetfrog/protocol/dashboard/approvals";
import type { ActionOutcome } from "@fleetfrog/protocol/domain/action";
import type {
  Inspection,
  InspectionResult,
  WorktreeInspection,
} from "@fleetfrog/protocol/domain/trash";

const worktreePath = "/elsewhere/pruning";

function ofCopy(changes: Partial<Inspection> = {}): InspectionResult {
  assert(inspected._tag === "Inspected");

  return {
    _tag: "Inspected",
    inspection: { ...inspected.inspection, linkedWorktrees: 0, ...changes },
  };
}

const ofWorktree = (changes: Partial<WorktreeInspection> = {}): InspectionResult => ({
  _tag: "WorktreeInspected",
  inspection: {
    sha: "d4",
    fingerprint: "machine-secret",
    path: worktreePath,
    missing: null,
    branch: "pruning",
    locked: "on a USB drive",
    changedFiles: 1,
    untrackedFiles: 0,
    unreachableCommits: 0,
    nestedRepository: null,
    ignored: { items: [{ path: ".env", sizeBytes: 10 }], total: 1 },
    caches: [],
    names: { changed: { items: ["trellis.ts"], total: 1 }, untracked: none },
    ...changes,
  },
});

const setup = Effect.gen(function* () {
  const client = yield* cleanupClient;
  const { hub, owner, machineId, inspect, list, act, next } = client;
  const page = approvalPage(hub, owner);

  const ask = Effect.fnUntraced(function* (
    result: InspectionResult,
    input: { readonly reason?: string; readonly changes?: string } = {},
  ) {
    const copy = result._tag === "Inspected";
    const inspectionId = yield* inspect(result, copy ? undefined : worktreePath);
    const { revision } = yield* list(copy ? "delete-copy" : "remove-worktree", inspectionId);
    assert(revision);

    return yield* receiptOf(
      yield* act(copy ? "DeleteCopy" : "RemoveWorktree", { inspectionId, ...input }, revision),
    );
  });

  const answer = Effect.fnUntraced(function* (result: InspectionResult) {
    const { requestId } = yield* next("Inspect");
    yield* hub.agent.ReportInspection({ requestId, result }, hub.asMachine);
  });

  const open = Effect.fnUntraced(function* (id: string, result: InspectionResult) {
    const checked = yield* page.watch(id).pipe(
      Stream.filter((approval) => approval._tag !== "Waiting" || !approval.checking),
      Stream.runHead,
      Effect.forkChild,
    );

    yield* answer(result);
    yield* Fiber.join(checked);

    return waiting(yield* page.show(id));
  });

  const approve = Effect.fnUntraced(function* (
    id: string,
    revision: string,
    result: InspectionResult,
  ) {
    const approving = yield* page.approve(id, revision).pipe(Effect.forkChild);
    yield* answer(result);

    return yield* Fiber.join(approving);
  });

  return { ...client, page, ask, answer, open, approve, where: { machineId, path: checkoutPath } };
});

function lostFrom(findings: ApprovalFindings | null) {
  assert(findings?._tag === "DeleteCopy" || findings?._tag === "RemoveWorktree");

  return findings.lost.map(({ kind, items }) => [kind, items.map(({ name }) => name)]);
}

for (const { name, legacy, changedSinceAsked } of [
  { name: "cache growth before review counts as a change", legacy: false, changedSinceAsked: true },
  {
    name: "requests saved without a cache fingerprint still compare the copy",
    legacy: true,
    changedSinceAsked: false,
  },
]) {
  test(
    name,
    liveEffect(() =>
      Effect.gen(function* () {
        const { hub, inspect, list, act, open } = yield* setup;

        const inspectionId = yield* inspect(
          ofCopy({ linkedWorktrees: 1, cacheDeletionFingerprint: "caches:first" }),
        );

        const { revision } = yield* list("trash", inspectionId);
        assert(revision);

        const { requestId } = yield* receiptOf(
          yield* act("Trash", { inspectionId, removeCaches: true }, revision),
        );

        if (legacy) {
          yield* hub.sql`update approval_requests
          set input_json = (input_json::jsonb - 'cacheDeletionFingerprint')::text
          where id = ${requestId}`;
        }

        const shown = yield* open(
          requestId,
          ofCopy({
            linkedWorktrees: 1,
            cacheDeletionFingerprint: "caches:larger",
            caches: [{ path: "node_modules", sizeBytes: 8000 }],
          }),
        );

        assert.match(shown.findings, {
          _tag: "Trash",
          changedSinceAsked,
          caches: { items: [{ name: "node_modules", sizeBytes: 8000, isNew: false }] },
        });
      }),
    ),
  );
}

test(
  "deleting caches while trashing a copy waits for approval of the latest inspection",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, inspect, list, act, page, open, finish, answer } = yield* setup;
      const old = yield* inspect(inspected);
      const previous = yield* list("trash", old);
      assert(previous.revision);
      assert.match(
        yield* Effect.flip(
          act("Trash", { inspectionId: old, removeCaches: true }, previous.revision),
        ),
        { _tag: "InvalidAction" },
      );
      assert(inspected._tag === "Inspected");

      const inspectionId = yield* inspect({
        _tag: "Inspected",
        inspection: { ...inspected.inspection, cacheDeletionFingerprint: "caches:first" },
      });

      const { revision } = yield* list("trash", inspectionId);
      assert(revision);

      const { requestId } = yield* receiptOf(
        yield* act("Trash", { inspectionId, removeCaches: true }, revision),
      );

      assert.deepEqual(yield* hub.sql`select id from action_runs`, []);

      const reviewed: InspectionResult = {
        _tag: "Inspected",
        inspection: {
          ...inspected.inspection,
          fingerprint: "rechecked",
          cacheDeletionFingerprint: "caches:rechecked",
          caches: [
            ...inspected.inspection.caches,
            ...Array.from({ length: 100 }, (_, index) => ({
              path: `folder-${index}/target`,
              sizeBytes: 40,
            })),
          ],
        },
      };

      const shown = yield* open(requestId, reviewed);

      assert.match(shown, {
        action: "Trash",
        findings: {
          _tag: "Trash",
          linkedWorktrees: 1,
          changedSinceAsked: true,
          caches: { total: 101 },
        },
      });
      assert(shown.findings?._tag === "Trash");
      assert.equal(shown.findings.caches.items.length, 101);
      assert.match(shown.findings.caches.items[0], { name: "folder-0/target", isNew: true });
      assert.match(shown.findings.caches.items.at(-1), {
        name: "node_modules",
        sizeBytes: 4000,
        isNew: false,
      });
      const click = (review: string) => page.approve(requestId, review).pipe(Effect.forkChild);
      const approving = yield* click(shown.revision);

      const changed: InspectionResult = {
        _tag: "Inspected",
        inspection: {
          ...reviewed.inspection,
          cacheDeletionFingerprint: "caches:changed",
          caches: [{ path: "node_modules", sizeBytes: 6500 }],
        },
      };

      yield* answer(changed);
      const refreshed = waiting(yield* Fiber.join(approving));
      assert.match(refreshed.findings, {
        caches: { items: [{ name: "node_modules", sizeBytes: 6500 }] },
      });
      assert.deepEqual(yield* hub.sql`select id from action_runs`, []);
      const confirmed = yield* click(refreshed.revision);
      yield* answer(changed);
      assert.equal((yield* Fiber.join(confirmed))._tag, "Running");
      assert.deepEqual(
        yield* finish({ _tag: "Succeeded", result: { _tag: "Trashed", freedBytes: 6500 } }),
        {
          _tag: "Trash",
          path: checkoutPath,
          fingerprint: "caches:changed",
          removeCaches: true,
        },
      );
    }),
  ),
);

test(
  "a person sees everything only the copy has, approves it, and only that copy is deleted",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, page, ask, open, approve, finish, list } = yield* setup;
      const { requestId } = yield* ask(ofCopy(), { reason: "It moved to the new repo." });

      const checking = waiting(yield* page.show(requestId));
      assert.match(checking, { checking: true, findings: null, problem: /still|checking/i });
      assert.match(yield* page.approve(requestId, checking.revision), {
        _tag: "Waiting",
        checking: true,
      });

      const shown = yield* open(requestId, ofCopy());
      assert.match(shown, {
        action: "DeleteCopy",
        reason: "It moved to the new repo.",
        checking: false,
        problem: null,
        findings: { changedSinceAsked: false, sizeBytes: 9000, unpushedCommits: 3 },
      });
      assert.deepEqual(lostFrom(shown.findings), [
        ["UnpushedBranch", ["grafting"]],
        ["IgnoredFile", [".env"]],
        ["Stash", ["Half a trellis"]],
        ["TrashedStash", ["Old fence"]],
      ]);
      assert(!JSON.stringify(shown).includes("machine-secret"));

      assert.equal((yield* approve(requestId, shown.revision, ofCopy()))._tag, "Running");
      assert.deepEqual(yield* finish({ _tag: "Succeeded", result: { _tag: "Deleted" } }), {
        _tag: "Delete",
        path: checkoutPath,
        fingerprint: "machine-secret",
        discardUniqueWork: true,
      });
      assert.match(yield* page.show(requestId), { _tag: "Finished", done: 1, kept: 0 });
      assert.match((yield* list("requests", requestId)).current, [{ state: "Done" }]);
      assert.deepEqual(yield* hub.sql`select count(*)::integer as runs from action_runs`, [
        { runs: 1 },
      ]);
    }),
  ),
);

test(
  "the page says when the copy has changed since the client asked, and marks what's new",
  liveEffect(() =>
    Effect.gen(function* () {
      const { ask, open, page, git, copy, report, answer } = yield* setup;
      const { requestId } = yield* ask(ofCopy());

      const later = ofCopy({
        fingerprint: "later",
        untrackedFiles: 1,
        names: { ...foundNames, untracked: { items: ["harvest.csv"], total: 1 } },
      });

      const shown = yield* open(requestId, later);
      assert.match(shown, { problem: null, findings: { changedSinceAsked: true } });
      assert(shown.findings?._tag === "DeleteCopy");
      assert.deepEqual(
        shown.findings.lost.flatMap(({ items }) =>
          items.filter(({ isNew }) => isNew).map(({ name }) => name),
        ),
        ["harvest.csv"],
      );

      const watching = yield* page.watch(requestId).pipe(
        Stream.filter((approval) => approval._tag === "Waiting" && approval.checking),
        Stream.runHead,
        Effect.forkChild,
      );

      yield* report({
        ...copy,
        status: {
          _tag: "Read",
          git: { ...git, untracked: { items: ["harvest.csv", "frost.csv"], total: 2 } },
        },
      });
      yield* Fiber.join(watching);
      assert.match(yield* page.approve(requestId, shown.revision), {
        _tag: "Waiting",
        checking: true,
      });
      yield* answer(ofCopy({ fingerprint: "latest" }));
    }),
  ),
);

test(
  "a person sees which clones deleting a copy breaks, and must look again if another appears",
  liveEffect(() =>
    Effect.gen(function* () {
      const { inspect, list, ask, open, approve } = yield* setup;

      const borrowed = (...items: ReadonlyArray<string>) => ({
        borrowingClones: { items, total: items.length },
      });

      for (const { area, linkedWorktrees, until } of [
        { area: "trash", linkedWorktrees: 1, until: "until you restore it" },
        { area: "delete-copy", linkedWorktrees: 0, until: "for good" },
      ]) {
        const plain = yield* list(area, yield* inspect(ofCopy({ linkedWorktrees })));
        assert(!JSON.stringify(plain).includes("borrowingClones"));

        const warned = yield* list(
          area,
          yield* inspect(ofCopy({ linkedWorktrees, ...borrowed("/src/shed") })),
        );

        assert.contains(JSON.stringify(warned.current), "/src/shed");
        assert.contains(JSON.stringify(warned.help), `break ${until}. Tell your person`);
        assert.contains(
          JSON.stringify(warned.help),
          "finish any merge, rebase, cherry-pick or revert in them, then run git repack -a in every one",
        );
      }

      const { requestId } = yield* ask(ofCopy(borrowed("/src/shed")));
      const first = yield* open(requestId, ofCopy(borrowed("/src/shed")));
      assert.match(first, {
        problem: null,
        findings: { borrowingClones: { items: ["/src/shed"], total: 1 } },
      });

      const another = ofCopy(borrowed("/src/barn", "/src/shed"));
      const second = waiting(yield* approve(requestId, first.revision, another));
      assert.notEqual(second.revision, first.revision);
      assert.match(second.findings, {
        borrowingClones: { items: ["/src/barn", "/src/shed"], total: 2 },
      });
      assert.equal((yield* approve(requestId, second.revision, another))._tag, "Running");
    }),
  ),
);

test(
  "a copy with linked worktrees, or whose agent can't name what's in it, can't be deleted for good",
  liveEffect(() =>
    Effect.gen(function* () {
      const { inspect, list, ask, open } = yield* setup;
      assert(inspected._tag === "Inspected");
      const { names: _, ...unnamed } = inspected.inspection;

      const refusals: ReadonlyArray<readonly [InspectionResult, string]> = [
        [inspected, "linked worktrees first"],
        [
          { _tag: "Inspected", inspection: { ...unnamed, linkedWorktrees: 0 } },
          "Update FleetFrog on it first",
        ],
        [ofCopy({ deletionProblem: "It holds another repo." }), "another repo"],
      ];

      for (const [result, reason] of refusals) {
        const page = yield* list("delete-copy", yield* inspect(result));
        assert.contains(JSON.stringify(page.current), reason);
      }

      const { requestId } = yield* ask(ofCopy());
      assert.match(yield* open(requestId, inspected), { problem: /linked worktrees first/ });
    }),
  ),
);

test(
  "a report waiting for approval to commit stops deletion of a replacement repo",
  liveEffect(() =>
    Effect.gen(function* () {
      const { ask, open, page, approve, copy, report, reportDuringDispatch } = yield* setup;
      const { requestId } = yield* ask(ofCopy());
      const { revision } = yield* open(requestId, ofCopy());

      yield* reportDuringDispatch(
        report({
          ...copy,
          identity: { _tag: "Remote", host: "example.test", path: "replacement" },
          originUrl: "https://example.test/replacement",
        }),
        approve(requestId, revision, ofCopy()),
      );

      assert.match(yield* page.show(requestId), {
        _tag: "Finished",
        outcome: { _tag: "Skipped", reason: { _tag: "ChangedSinceInspection" } },
      });
    }),
  ),
);

test(
  "a machine that stops because the copy changed deletes nothing, and the client hears so",
  liveEffect(() =>
    Effect.gen(function* () {
      const { ask, open, page, approve, finish, list } = yield* setup;
      const { requestId } = yield* ask(ofCopy());
      const { revision } = yield* open(requestId, ofCopy());
      yield* approve(requestId, revision, ofCopy());

      const outcome: ActionOutcome = {
        _tag: "Skipped",
        reason: { _tag: "ChangedSinceInspection" },
      };

      yield* finish(outcome);
      assert.match(yield* page.show(requestId), { _tag: "Finished", outcome, done: 0, kept: 1 });
      assert.match((yield* list("requests", requestId)).current, [{ state: "Failed" }]);
    }),
  ),
);

test(
  "a worktree with changes, ignored files and a lock waits for approval",
  liveEffect(() =>
    Effect.gen(function* () {
      const { ask, open, page, finish } = yield* setup;
      const { requestId } = yield* ask(ofWorktree(), { changes: "Discard" });
      const shown = yield* open(requestId, ofWorktree());
      assert.match(shown, {
        name: "pruning",
        problem: null,
        findings: {
          _tag: "RemoveWorktree",
          branch: "pruning",
          changesGoTo: "Trash",
          changes: [{ kind: "ChangedFile", items: [{ name: "trellis.ts" }] }],
          locked: "on a USB drive",
        },
      });
      assert.deepEqual(lostFrom(shown.findings), [["IgnoredFile", [".env"]]]);
      yield* page.approve(requestId, shown.revision);
      assert.deepEqual(
        yield* finish({
          _tag: "Succeeded",
          result: {
            _tag: "WorktreeRemoved",
            branchDeleted: false,
            stashedFiles: 0,
            discardedFiles: 1,
            savedCommits: 0,
            deletedIgnored: 1,
          },
        }),
        {
          _tag: "RemoveWorktree",
          path: checkoutPath,
          worktree: worktreePath,
          fingerprint: "machine-secret",
          discardChanges: true,
          deleteBranch: null,
        },
      );
    }),
  ),
);

test(
  "a person who is no longer an admin is told so, without waiting for a check that won't run",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, page, ask } = yield* setup;
      const { requestId } = yield* ask(ofCopy());
      yield* hub.sql`update users set role='user'`;
      assert.match(waiting(yield* page.show(requestId)), {
        checking: false,
        problem: "Only an admin can approve this.",
      });
    }),
  ),
);

const measuredBuilds = Effect.gen(function* () {
  const client = yield* setup;
  const { hub, copy, sibling, git, report, act, machineId, review, next } = client;
  const lastCommit = { sha: "a1", subject: "Graft", committedAt: hub.now };
  const status = { _tag: "Read" as const, git: { ...git, lastCommit } };
  yield* report({ ...copy, status }, { ...sibling, status });
  const paths = [copy.path, sibling.path];

  const measure = Effect.fnUntraced(function* (
    stamp: string,
    privateRebuildableBytes: number = 4000,
  ) {
    yield* act(
      "MeasureDiskUse",
      { machineId, change: "Start" },
      yield* review("disk-use", machineId),
    );
    const { requestId } = yield* next("MeasureDiskUse");
    yield* hub.agent.ReportDiskUse(
      {
        requestId,
        result: {
          _tag: "Measured",
          use: {
            measuredAt: yield* DateTime.now,
            disk: {
              name: "Orchard",
              holdsHome: true,
              totalBytes: 20000,
              freeBytes: 1000,
              purgeableBytes: 0,
            },
            sharesBlocks: false,
            groups: [],
            checkouts: paths.map((path, index) => ({
              path,
              bytes: 9000,
              rebuildableBytes: 4000,
              privateRebuildableBytes,
              changedAt: null,
              incomplete: false,
              cleanup: {
                repositoryKey: orchard,
                folderId: "folder-secret" + String(index),
                branch: "main",
                commit: "a1",
              },
              rebuildableFolders: [{ path: "node_modules", stamp }],
            })),
          },
        },
      },
      hub.asMachine,
    );
  });

  const askBuilds = Effect.fnUntraced(function* (selected: readonly string[] = paths) {
    const revision = yield* review("clear-build-files", machineId);

    return yield* receiptOf(
      yield* act("ClearRebuildable", { machineId, paths: selected }, revision),
    );
  });

  return { ...client, paths, measure, askBuilds };
});

test(
  "one approval clears only the measured build folders in both copies",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, list, machineId, paths, page, measure, askBuilds, commands } =
        yield* measuredBuilds;

      assert.match((yield* list("clear-build-files", machineId)).current, { copies: [] });
      yield* measure("stamp-secret");
      const available = yield* list("clear-build-files", machineId);
      assert(!JSON.stringify(available).includes("secret"));
      const { requestId } = yield* askBuilds();
      const checking = waiting(yield* page.show(requestId));
      assert(checking.checking);
      assert.equal(checking.findings, null);
      assert.equal((yield* page.approve(requestId, checking.revision))._tag, "Waiting");

      const checked = yield* page.watch(requestId).pipe(
        Stream.filter((approval) => approval._tag !== "Waiting" || !approval.checking),
        Stream.runHead,
        Effect.forkChild,
      );

      const checks = yield* commands.pipe(
        Stream.filter((command) => command._tag === "Inspect"),
        Stream.take(2),
        Stream.runCollect,
      );

      for (const check of checks) {
        assert(check.localOnly);
        yield* hub.agent.ReportInspection(
          { requestId: check.requestId, result: inspected },
          hub.asMachine,
        );
      }

      yield* Fiber.join(checked);
      const shown = waiting(yield* page.show(requestId));
      assert.equal(shown.problem, null);
      assert(shown.findings?._tag === "ClearRebuildable");
      assert.deepEqual(
        shown.findings.items,
        paths.map((path) => ({ path, bytes: 4000, folders: ["node_modules"] })),
      );
      assert(!JSON.stringify(shown).includes("secret"));
      assert.equal((yield* page.approve(requestId, shown.revision))._tag, "Running");
      const seen = [];

      const sent = yield* commands.pipe(
        Stream.filter((command) => command._tag === "RunCleanup"),
        Stream.take(2),
        Stream.runCollect,
      );

      for (const { runId, request, target } of sent) {
        seen.push(request.path);
        assert.deepEqual(request, {
          _tag: "ClearRebuildable",
          path: request.path,
          folders: [{ path: "node_modules", stamp: "stamp-secret" }],
        });
        assert.equal(target.folderId, "folder-secret" + String(paths.indexOf(request.path)));
        yield* hub.agent.ReportAction(
          {
            runId,
            update: {
              _tag: "Finished",
              outcome: { _tag: "Succeeded", result: { _tag: "RebuildableCleared" } },
              output: [],
            },
          },
          hub.asMachine,
        );
      }

      assert.deepEqual(seen.toSorted(), paths.toSorted());
      assert.equal((yield* page.show(requestId))._tag, "Finished");
      assert.match((yield* list("clear-build-files", machineId)).current, { copies: [] });
      yield* measure("rebuilt");
      assert.match((yield* list("clear-build-files", machineId)).current, {
        copies: paths.map((path) => ({ path })),
      });
    }),
  ),
);

test(
  "a new measurement invalidates the list and approval and local edits prevent clearing",
  liveEffect(() =>
    Effect.gen(function* () {
      const { page, measure, askBuilds, open, review, act, machineId } = yield* measuredBuilds;
      const paths = [checkoutPath];
      yield* measure("first");
      const revision = yield* review("clear-build-files", machineId);
      assert.equal(
        (yield* Effect.flip(
          act("ClearRebuildable", { machineId, paths: ["/elsewhere"] }, revision),
        ))._tag,
        "InvalidAction",
      );
      const { requestId } = yield* askBuilds(paths);
      const shown = yield* open(requestId, inspected);
      yield* measure("second");
      assert.equal(
        (yield* Effect.flip(act("ClearRebuildable", { machineId, paths }, revision)))._tag,
        "ActionChanged",
      );
      assert.match(yield* page.approve(requestId, shown.revision), {
        _tag: "Waiting",
        problem: /changed/,
      });
      yield* page.decline(requestId);
      const dirty = yield* askBuilds(paths);
      const blocked = yield* open(dirty.requestId, ofCopy({ changedFiles: 1 }));
      assert.match(blocked, { problem: /Local edits or untracked files\. After fixing/ });
      assert.contains(blocked.problem ?? "", checkoutPath);
      assert.equal((yield* page.approve(dirty.requestId, blocked.revision))._tag, "Waiting");
    }),
  ),
);

test(
  "revoking the client's access during dispatch keeps the build files",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, page, measure, askBuilds, open } = yield* measuredBuilds;
      yield* measure("first");
      const { requestId } = yield* askBuilds([checkoutPath]);
      const shown = yield* open(requestId, inspected);
      yield* hub.sql`create function drop_access() returns trigger language plpgsql as $$
      begin update project_grants set fleet_actions=false; return null; end $$`;
      yield* hub.sql`create trigger drop_access after insert on action_runs
      for each row execute function drop_access()`;
      yield* page.approve(requestId, shown.revision);
      assert.match(yield* page.show(requestId), {
        _tag: "Finished",
        outcome: { _tag: "Skipped", reason: { _tag: "ChangedSinceInspection" } },
      });
    }),
  ),
);

test(
  "the approval distinguishes an offline machine from a removed one",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, owner, machineId, page, measure, askBuilds } = yield* measuredBuilds;
      yield* measure("first");
      const { requestId } = yield* askBuilds();
      yield* hub.agents.disconnect(machineId);
      assert.match(yield* page.show(requestId), {
        _tag: "Waiting",
        checking: false,
        problem: /offline/,
      });
      yield* hub.dashboard.RemoveMachine({ machineId }, { headers: { cookie: owner } });
      assert.match(yield* page.show(requestId), {
        _tag: "Waiting",
        checking: false,
        problem: /removed/,
      });
    }),
  ),
);

test(
  "a changed space estimate needs another look at the same request",
  liveEffect(() =>
    Effect.gen(function* () {
      const { page, measure, askBuilds, open } = yield* measuredBuilds;
      yield* measure("first");
      const { requestId } = yield* askBuilds([checkoutPath]);
      const shown = yield* open(requestId, inspected);
      yield* measure("first", 2000);
      const updated = waiting(yield* page.approve(requestId, shown.revision));
      assert.equal(updated.problem, null);
      assert.notEqual(updated.revision, shown.revision);
      assert.match(updated.findings, {
        _tag: "ClearRebuildable",
        items: [{ path: checkoutPath, bytes: 2000 }],
      });
      assert.equal((yield* page.approve(requestId, updated.revision))._tag, "Running");
    }),
  ),
);

test(
  "a changed archive folder excludes only the affected checkout from build approval",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, machineId, measure, review, act, sibling, list } = yield* measuredBuilds;
      yield* measure("same");
      const revision = yield* review("clear-build-files", machineId);
      yield* hub.machines.setArchiveFolder({ machineId, folder: sibling.path });
      yield* hub.feed.invalidate;
      const onlyMain = yield* review("clear-build-files", machineId);
      assert.match((yield* list("clear-build-files", machineId)).current, {
        copies: [{ path: checkoutPath }],
      });
      yield* receiptOf(
        yield* act("ClearRebuildable", { machineId, paths: [checkoutPath] }, revision),
      );
      assert.equal(
        (yield* Effect.flip(
          act("ClearRebuildable", { machineId, paths: [sibling.path] }, revision),
        ))._tag,
        "ActionChanged",
      );
      yield* hub.machines.setArchiveFolder({ machineId, folder: null });
      yield* hub.feed.invalidate;
      assert.equal(
        (yield* Effect.flip(
          act("ClearRebuildable", { machineId, paths: [sibling.path] }, onlyMain),
        ))._tag,
        "InvalidAction",
      );
    }),
  ),
);

test(
  "an offline machine explains an empty list of build folders",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, machineId, list } = yield* measuredBuilds;
      yield* hub.agents.disconnect(machineId);
      assert.match((yield* list("clear-build-files", machineId)).current, {
        blocked: /offline/,
        copies: [],
      });
    }),
  ),
);

test(
  "a failed build inspection tells the owner how to try again",
  liveEffect(() =>
    Effect.gen(function* () {
      const { measure, askBuilds, answer, page } = yield* measuredBuilds;
      yield* measure("first");
      const { requestId } = yield* askBuilds([checkoutPath]);

      const blocked = yield* page.watch(requestId).pipe(
        Stream.filter((a) => a._tag === "Waiting" && !a.checking),
        Stream.runHead,
        Effect.forkChild,
      );

      yield* answer({ _tag: "Failed", message: "Timed out." });
      const result = yield* Fiber.join(blocked);
      assert.match(Option.getOrThrow(result), { problem: /Timed out\. Reload/ });
    }),
  ),
);
