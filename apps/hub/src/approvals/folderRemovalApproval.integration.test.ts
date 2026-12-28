import { Effect, Fiber, Stream } from "effect";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { cleanupClient, foundNames, inspected, none } from "../client/testCleanupClient.ts";
import { checkoutPath } from "../client/testFleetClient.ts";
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

  return { ...client, page, ask, answer, open, where: { machineId, path: checkoutPath } };
});

function lostFrom(findings: ApprovalFindings | null) {
  assert(findings?._tag === "DeleteCopy" || findings?._tag === "RemoveWorktree");

  return findings.lost.map(({ kind, items }) => [kind, items.map(({ name }) => name)]);
}

test(
  "a person sees everything only the copy has, approves it, and only that copy is deleted",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, page, ask, open, finish, list } = yield* setup;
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

      assert.equal((yield* page.approve(requestId, shown.revision))._tag, "Running");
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
      const { ask, open, page, copy, report, reportDuringDispatch } = yield* setup;
      const { requestId } = yield* ask(ofCopy());
      const { revision } = yield* open(requestId, ofCopy());

      yield* reportDuringDispatch(
        report({
          ...copy,
          identity: { _tag: "Remote", host: "example.test", path: "replacement" },
          originUrl: "https://example.test/replacement",
        }),
        page.approve(requestId, revision),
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
      const { ask, open, page, finish, list } = yield* setup;
      const { requestId } = yield* ask(ofCopy());
      const { revision } = yield* open(requestId, ofCopy());
      yield* page.approve(requestId, revision);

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
