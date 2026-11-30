import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { Deferred, Duration, Effect, Fiber, Option } from "effect";
import { TestClock } from "effect/testing";
import { assert, beforeAll, describe, env, test } from "ubqtest";

import { RunId } from "@fleetfrog/protocol/domain/activity";
import { nothingUnique, TrashId } from "@fleetfrog/protocol/domain/trash";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { inheritedEnvironment } from "../config/environment.ts";
import { locateCheckout } from "../git/readCheckout.ts";
import { readLinkedWorktrees } from "../git/worktrees.ts";
import { makeScanner } from "../scheduling/scanner.ts";
import { temporaryDirectory } from "../testing/temporaryDirectory.ts";
import { listTrash } from "../trash/trashFolder.ts";
import { makeActionRunner } from "./actionRunner.ts";
import { nothingDiscarded } from "./discardedChanges.ts";

import type { ScanReport } from "@fleetfrog/protocol/agent/rpcs";
import type { ActionRequest, ActionUpdate } from "@fleetfrog/protocol/domain/action";

import type { AuditEntry } from "../audit/auditLog.ts";
import type { AgentPolicy } from "../config/agentPolicy.ts";

beforeAll(() => {
  env({
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@example.com",
  });
});

function git(cwd: string, ...args: Array<string>) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...inheritedEnvironment(),
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
      GIT_CONFIG_GLOBAL: "/dev/null",
    },
  }).trim();
}

function createFixture(root: string) {
  const upstream = path.join(root, "upstream");
  const clone = path.join(root, "projects", "clone");

  git(root, "init", "-q", "-b", "main", upstream);
  writeFileSync(path.join(upstream, "readme.md"), "one\n");
  git(upstream, "add", ".");
  git(upstream, "commit", "-q", "-m", "First");
  git(root, "clone", "-q", upstream, clone);
  writeFileSync(path.join(upstream, "readme.md"), "two\n");
  git(upstream, "commit", "-q", "-am", "Second");

  return { root, upstream, clone };
}

const runIds = {
  first: RunId.make("00000000-0000-4000-8000-000000000001"),
  second: RunId.make("00000000-0000-4000-8000-000000000002"),
};

function pathsHeldByHub(reports: ReadonlyArray<ScanReport>) {
  const paths = new Set<string>();

  for (const report of reports) {
    if (report._tag === "Discovery") {
      paths.clear();
      report.checkouts.forEach((checkout) => paths.add(checkout.path));
    } else if (report._tag === "Status") {
      report.removedPaths.forEach((removed) => paths.delete(removed));
      report.changed.forEach((checkout) => paths.add(checkout.path));
    }
  }

  return [...paths].toSorted();
}

const makeHarness = Effect.fn("makeHarness")(function* (options: {
  readonly roots: ReadonlyArray<string>;
  readonly archiveFolder: string | null;
  readonly trashDirectory: string;
  readonly policy: AgentPolicy;
  readonly discovered?: Effect.Effect<void> | undefined;
}) {
  const updates = new Map<RunId, Array<ActionUpdate>>();
  const reports: Array<ScanReport> = [];
  const audit: Array<AuditEntry> = [];
  const rescannedBeforeFinishing: Array<boolean> = [];
  const signals = new Map<string, Deferred.Deferred<ActionUpdate>>();

  const signalFor = (runId: RunId, kind: "Started" | "Finished") => {
    const key = `${runId}:${kind}`;
    const existing = signals.get(key);

    if (existing !== undefined) {
      return existing;
    }

    const created = Deferred.makeUnsafe<ActionUpdate>();

    signals.set(key, created);

    return created;
  };

  const folders = () => ({ roots: options.roots, archiveFolder: options.archiveFolder });

  const scanner = makeScanner({
    githubLogin: null,
    trashDirectory: options.trashDirectory,
    folders,
    report: (report) => Effect.sync(() => reports.push(report)),
  });

  const discover = scanner.discover({
    ...folders(),
    githubMaximumAge: Duration.zero,
    t3Code: null,
  });

  if (options.discovered === undefined) {
    yield* discover;
  }

  const runner = yield* makeActionRunner({
    catalogue: {
      ...scanner,
      discovered: options.discovered ?? scanner.discovered,
      rescanRepository: (commonDirectory) =>
        Effect.sync(() => {
          rescannedBeforeFinishing.push(
            [...updates.values()].every((sent) => sent.every(({ _tag }) => _tag !== "Finished")),
          );
        }).pipe(Effect.andThen(scanner.rescanRepository(commonDirectory))),
    },
    folders,
    trashDirectory: options.trashDirectory,
    loadPolicy: Effect.succeed(options.policy),
    report: (runId, update) =>
      Effect.sync(() => {
        updates.set(runId, [...(updates.get(runId) ?? []), update]);
      }).pipe(
        Effect.andThen(
          update._tag === "Started" || update._tag === "Finished"
            ? Deferred.succeed(signalFor(runId, update._tag), update)
            : Effect.void,
        ),
      ),
    audit: (entry) => Effect.sync(() => audit.push(entry)),
  });

  return {
    runner,
    discover,
    audit,
    rescannedBeforeFinishing,
    reportedPaths: () => pathsHeldByHub(reports),
    updates: (runId: RunId) => (updates.get(runId) ?? []).map(({ _tag }) => _tag),
    run: (request: ActionRequest, runId: RunId = runIds.first) =>
      runner.run(runId, request).pipe(Effect.andThen(Deferred.await(signalFor(runId, "Finished")))),
    inspect: (checkoutPath: string) =>
      runner
        .inspect({ path: checkoutPath, worktree: null })
        .pipe(
          Effect.flatMap((result) =>
            result._tag === "Inspected"
              ? Effect.succeed(result.inspection)
              : Effect.die(new Error(`Inspection failed: ${JSON.stringify(result)}`)),
          ),
        ),
    inspectWorktree: (checkoutPath: string, worktree: string) =>
      runner
        .inspect({ path: checkoutPath, worktree })
        .pipe(
          Effect.flatMap((result) =>
            result._tag === "WorktreeInspected"
              ? Effect.succeed(result.inspection)
              : Effect.die(new Error(`Inspection failed: ${JSON.stringify(result)}`)),
          ),
        ),
    started: (runId: RunId) => Deferred.await(signalFor(runId, "Started")),
    outcome: (runId: RunId) => Deferred.await(signalFor(runId, "Finished")),
  };
});

const withCleanup: AgentPolicy = { allowedTiers: ["git", "cleanup"] };

const setUp = (
  policy: AgentPolicy = { allowedTiers: ["git"] },
  archiveFolder: string | null = null,
  discovered?: Effect.Effect<void>,
) =>
  Effect.gen(function* () {
    const fixture = createFixture(yield* temporaryDirectory("fleetfrog-actions-"));

    const harness = yield* makeHarness({
      roots: [path.join(fixture.root, "projects")],
      archiveFolder: archiveFolder === null ? null : path.join(fixture.root, archiveFolder),
      trashDirectory: path.join(fixture.root, "trash"),
      policy,
      discovered,
    });

    return { ...fixture, ...harness };
  });

describe("action runner", () => {
  test(
    "waits for the first discovery walk before looking for the checkout",
    testEffect(() =>
      Effect.gen(function* () {
        const walk = yield* Deferred.make<void>();

        const { runner, discover, clone, updates, outcome } = yield* setUp(
          undefined,
          null,
          Deferred.await(walk),
        );

        yield* runner.run(runIds.first, { _tag: "Fetch", path: clone });
        yield* Effect.yieldNow;
        assert.deepEqual(updates(runIds.first), []);
        yield* discover;
        yield* Deferred.succeed(walk, undefined);
        assert.match(yield* outcome(runIds.first), {
          outcome: { _tag: "Succeeded", result: { _tag: "Fetched" } },
        });
      }),
    ),
  );

  test(
    "says why when the first discovery walk takes too long",
    testEffect(() =>
      Effect.gen(function* () {
        const { runner, clone, outcome } = yield* setUp(undefined, null, Effect.never);

        yield* runner.run(runIds.first, { _tag: "Fetch", path: clone });
        yield* TestClock.adjust(Duration.minutes(2));
        const finished = yield* outcome(runIds.first);

        assert.contains(
          finished._tag === "Finished" && finished.outcome._tag === "Failed"
            ? finished.outcome.message
            : null,
          "hasn't finished finding",
        );
      }),
    ),
  );

  test(
    "pulls by fetching and fast-forwarding a clean checkout",
    testEffect(() =>
      Effect.gen(function* () {
        const { run, updates, audit, rescannedBeforeFinishing, clone, upstream } = yield* setUp();

        assert.match(yield* run({ _tag: "Pull", path: clone }), {
          outcome: { _tag: "Succeeded", result: { _tag: "FastForwarded", commits: 1 } },
        });
        assert.equal(git(clone, "rev-parse", "HEAD"), git(upstream, "rev-parse", "HEAD"));
        assert.equal(updates(runIds.first).at(0), "Started");
        assert.deepEqual(
          audit.map(({ event }) => event),
          ["ActionStarted", "ActionFinished"],
        );
        assert.deepEqual(rescannedBeforeFinishing, [true]);
      }),
    ),
  );

  test(
    "skips a pull when tracked files have changed, leaving the checkout alone",
    testEffect(() =>
      Effect.gen(function* () {
        const { run, clone } = yield* setUp();
        const before = git(clone, "rev-parse", "HEAD");

        writeFileSync(path.join(clone, "readme.md"), "edited\n");

        assert.match(yield* run({ _tag: "Pull", path: clone }), {
          outcome: { _tag: "Skipped", reason: { _tag: "UncommittedChanges", files: 1 } },
        });
        assert.equal(git(clone, "rev-parse", "HEAD"), before);
      }),
    ),
  );

  test(
    "refuses actions in a tier the owner has denied, before touching anything",
    testEffect(() =>
      Effect.gen(function* () {
        const { run, updates, audit, clone } = yield* setUp({ allowedTiers: [] });

        assert.match(yield* run({ _tag: "Fetch", path: clone }), {
          outcome: { _tag: "Skipped", reason: { _tag: "NotAllowed", tier: "git" } },
        });
        assert.deepEqual(updates(runIds.first), ["Finished"]);
        assert.deepEqual(
          audit.map(({ event }) => event),
          ["ActionRefused"],
        );
        assert.equal(existsSync(path.join(clone, ".git", "FETCH_HEAD")), false);
      }),
    ),
  );

  test(
    "reports a cancelled action waiting behind another on the same repository",
    testEffect(() =>
      Effect.gen(function* () {
        const { runner, run, started, outcome, updates, clone } = yield* setUp();
        const first = yield* Effect.forkChild(run({ _tag: "Pull", path: clone }));

        yield* started(runIds.first);
        yield* runner.run(runIds.second, { _tag: "Fetch", path: clone });
        yield* runner.cancel(runIds.second);

        assert.match(yield* outcome(runIds.second), { outcome: { _tag: "Cancelled" } });
        assert.deepEqual(updates(runIds.second), ["Finished"]);
        assert.match(yield* Fiber.await(first), {
          _tag: "Success",
          value: { outcome: { _tag: "Succeeded" } },
        });
      }),
    ),
  );

  test(
    "won't clone through a symbolic link that leads out of the discovery folders",
    testEffect(() =>
      Effect.gen(function* () {
        const { run, root } = yield* setUp();
        const outside = path.join(root, "outside");

        mkdirSync(outside);
        symlinkSync(outside, path.join(root, "projects", "link"));

        assert.match(
          yield* run({
            _tag: "Clone",
            url: "https://github.com/acme/shop.git",
            destination: path.join(root, "projects", "link", "shop"),
          }),
          {
            outcome: {
              _tag: "Failed",
              message: "The destination must be inside one of this machine's project folders.",
            },
          },
        );
        assert.equal(existsSync(path.join(outside, "shop")), false);
      }),
    ),
  );

  test(
    "never adds a refused clone's destination to the known checkouts",
    testEffect(() =>
      Effect.gen(function* () {
        const { run, reportedPaths, clone, root } = yield* setUp();
        const hidden = path.join(root, "projects", ".dotfiles");

        git(root, "init", "-q", hidden);

        assert.match(
          yield* run({
            _tag: "Clone",
            url: "https://github.com/acme/shop.git",
            destination: hidden,
          }),
          { outcome: { _tag: "Failed" } },
        );
        assert.deepEqual(reportedPaths(), [clone]);
      }),
    ),
  );

  test(
    "won't clone a URL that carries credentials or isn't HTTPS or SSH",
    testEffect(() =>
      Effect.gen(function* () {
        const { run, root } = yield* setUp();

        for (const url of ["https://user:token@github.com/acme/shop.git", "file:///srv/shop.git"]) {
          assert.match(
            yield* run({
              _tag: "Clone",
              url,
              destination: path.join(root, "projects", "shop"),
            }),
            { outcome: { _tag: "Failed" } },
          );
        }

        assert.equal(existsSync(path.join(root, "projects", "shop")), false);
      }),
    ),
  );

  test(
    "switches a clean checkout to another local branch",
    testEffect(() =>
      Effect.gen(function* () {
        const { run, clone } = yield* setUp();

        git(clone, "branch", "feature");
        writeFileSync(path.join(clone, "notes.txt"), "untracked\n");

        assert.match(
          yield* run({
            _tag: "Switch",
            path: clone,
            branch: "feature",
            stashChanges: false,
            discardChanges: false,
          }),
          {
            outcome: { _tag: "Succeeded", result: { _tag: "Switched", branch: "feature" } },
          },
        );
        assert.equal(git(clone, "branch", "--show-current"), "feature");
      }),
    ),
  );

  test(
    "won't switch while tracked files have changes",
    testEffect(() =>
      Effect.gen(function* () {
        const { run, clone } = yield* setUp();

        git(clone, "branch", "feature");
        writeFileSync(path.join(clone, "readme.md"), "edited\n");

        assert.match(
          yield* run({
            _tag: "Switch",
            path: clone,
            branch: "feature",
            stashChanges: false,
            discardChanges: false,
          }),
          {
            outcome: { _tag: "Skipped", reason: { _tag: "UncommittedChanges", files: 1 } },
          },
        );
        assert.equal(git(clone, "branch", "--show-current"), "main");
      }),
    ),
  );

  test(
    "stashes changes to tracked files first when asked, then switches",
    testEffect(() =>
      Effect.gen(function* () {
        const { run, clone } = yield* setUp();

        git(clone, "branch", "feature");
        writeFileSync(path.join(clone, "readme.md"), "edited\n");

        assert.match(
          yield* run({
            _tag: "Switch",
            path: clone,
            branch: "feature",
            stashChanges: true,
            discardChanges: false,
          }),
          {
            outcome: {
              _tag: "Succeeded",
              result: { _tag: "Switched", branch: "feature", stashedFiles: 1 },
            },
          },
        );
        assert.equal(git(clone, "branch", "--show-current"), "feature");
        assert.contains(git(clone, "stash", "list"), "before switching to feature");
      }),
    ),
  );

  test(
    "keeps a detached HEAD's own commits in the trash when switching away",
    testEffect(() =>
      Effect.gen(function* () {
        const { run, clone } = yield* setUp();

        git(clone, "switch", "-q", "--detach");
        writeFileSync(path.join(clone, "readme.md"), "detached\n");
        git(clone, "commit", "-q", "-am", "Only on a detached HEAD");

        const sha = git(clone, "rev-parse", "HEAD");

        assert.match(
          yield* run({
            _tag: "Switch",
            path: clone,
            branch: "main",
            stashChanges: false,
            discardChanges: false,
          }),
          {
            outcome: { _tag: "Succeeded", result: { _tag: "Switched", savedCommits: 1 } },
          },
        );
        assert.match(
          git(
            clone,
            "for-each-ref",
            "--format=%(refname) %(objectname)",
            "refs/fleetfrog/deleted/",
          ),
          new RegExp(`/detached-${RegExp.escape(`${sha.slice(0, 7)} ${sha}`)}$`),
        );
      }),
    ),
  );

  test(
    "won't switch to a branch another worktree has checked out",
    testEffect(() =>
      Effect.gen(function* () {
        const { run, clone, root } = yield* setUp();

        git(clone, "worktree", "add", "-q", "-b", "feature", path.join(root, "feature"));

        assert.match(
          yield* run({
            _tag: "Switch",
            path: clone,
            branch: "feature",
            stashChanges: false,
            discardChanges: false,
          }),
          {
            outcome: { _tag: "Skipped", reason: { _tag: "BranchInUse" } },
          },
        );
      }),
    ),
  );

  test(
    "stashes tracked and untracked changes, leaving a clean working tree",
    testEffect(() =>
      Effect.gen(function* () {
        const { run, clone } = yield* setUp();

        writeFileSync(path.join(clone, "readme.md"), "edited\n");
        writeFileSync(path.join(clone, "notes.txt"), "untracked\n");

        assert.match(yield* run({ _tag: "Stash", path: clone }), {
          outcome: { _tag: "Succeeded", result: { _tag: "Stashed", files: 2 } },
        });
        assert.equal(git(clone, "status", "--porcelain"), "");
        assert.contains(git(clone, "stash", "list"), "Stashed from FleetFrog");
      }),
    ),
  );

  test(
    "discards tracked and untracked changes into the trash, where they can be restored",
    testEffect(() =>
      Effect.gen(function* () {
        const { run, clone } = yield* setUp(withCleanup);

        writeFileSync(path.join(clone, "readme.md"), "edited\n");
        writeFileSync(path.join(clone, "notes.txt"), "untracked\n");

        assert.match(yield* run({ _tag: "Discard", path: clone }), {
          outcome: { _tag: "Succeeded", result: { _tag: "Discarded", files: 2 } },
        });
        assert.equal(git(clone, "status", "--porcelain"), "");
        assert.equal(git(clone, "stash", "list"), "");

        const ref = git(clone, "for-each-ref", "--format=%(refname)", "refs/fleetfrog/stashes");

        assert.match(
          yield* run(
            { _tag: "Restore", target: { _tag: "Stash", path: clone, ref } },
            runIds.second,
          ),
          { outcome: { _tag: "Succeeded", result: { _tag: "Restored" } } },
        );

        git(clone, "stash", "pop", "-q");

        assert.equal(readFileSync(path.join(clone, "readme.md"), "utf8"), "edited\n");
        assert.equal(existsSync(path.join(clone, "notes.txt")), true);
      }),
    ),
  );

  test(
    "leaves an older stash alone when Git finds nothing it can discard",
    testEffect(() =>
      Effect.gen(function* () {
        const { run, clone, upstream } = yield* setUp(withCleanup);

        writeFileSync(path.join(clone, "readme.md"), "kept in a stash\n");
        git(clone, "stash", "push", "-q", "-m", "user stash");
        git(clone, "-c", "protocol.file.allow=always", "submodule", "add", "-q", upstream, "sub");
        git(clone, "commit", "-q", "-m", "Add submodule");
        writeFileSync(path.join(clone, "sub", "readme.md"), "submodule edit\n");

        assert.match(yield* run({ _tag: "Discard", path: clone }), {
          outcome: { _tag: "Failed", message: nothingDiscarded },
        });
        assert.contains(git(clone, "stash", "list"), "user stash");
        assert.equal(git(clone, "for-each-ref", "refs/fleetfrog/stashes"), "");
      }),
    ),
  );

  test(
    "has nothing to discard in a clean checkout",
    testEffect(() =>
      Effect.gen(function* () {
        const { run, clone } = yield* setUp(withCleanup);

        assert.match(yield* run({ _tag: "Discard", path: clone }), {
          outcome: { _tag: "Skipped", reason: { _tag: "NoChanges" } },
        });
      }),
    ),
  );

  test(
    "discards changes to tracked files before switching only where cleanup is allowed",
    testEffect(() =>
      Effect.gen(function* () {
        const request = {
          _tag: "Switch",
          branch: "feature",
          stashChanges: false,
          discardChanges: true,
        } as const;

        const gitOnly = yield* setUp();

        git(gitOnly.clone, "branch", "feature");
        writeFileSync(path.join(gitOnly.clone, "readme.md"), "edited\n");

        assert.match(yield* gitOnly.run({ ...request, path: gitOnly.clone }), {
          outcome: { _tag: "Skipped", reason: { _tag: "NotAllowed", tier: "cleanup" } },
        });

        const { run, clone } = yield* setUp(withCleanup);

        git(clone, "branch", "feature");
        writeFileSync(path.join(clone, "readme.md"), "edited\n");

        assert.match(yield* run({ ...request, path: clone }), {
          outcome: {
            _tag: "Succeeded",
            result: { _tag: "Switched", stashedFiles: 0, discardedFiles: 1 },
          },
        });
        assert.equal(git(clone, "branch", "--show-current"), "feature");
        assert.equal(git(clone, "stash", "list"), "");
        assert.notEqual(
          git(clone, "for-each-ref", "--format=%(refname)", "refs/fleetfrog/stashes"),
          "",
        );
      }),
    ),
  );

  test(
    "moves branches to the trash and restores them at the same commit",
    testEffect(() =>
      Effect.gen(function* () {
        const { run, clone } = yield* setUp({ allowedTiers: ["git", "cleanup"] });

        git(clone, "branch", "feature");

        const sha = git(clone, "rev-parse", "feature");

        assert.match(
          yield* run({
            _tag: "DeleteBranches",
            path: clone,
            branches: [{ name: "feature", sha }],
          }),
          {
            outcome: { _tag: "Succeeded", result: { _tag: "BranchesDeleted", branches: 1 } },
          },
        );
        assert.equal(git(clone, "branch", "--list", "feature"), "");

        const ref = git(clone, "for-each-ref", "--format=%(refname)", "refs/fleetfrog/deleted");

        assert.match(ref, /^refs\/fleetfrog\/deleted\/\d+\/feature$/);

        git(clone, "branch", "feature");
        assert.match(
          yield* run(
            { _tag: "Restore", target: { _tag: "Branch", path: clone, ref } },
            runIds.second,
          ),
          {
            outcome: {
              _tag: "Succeeded",
              result: { _tag: "Restored", branch: "feature-restored" },
            },
          },
        );
        assert.equal(git(clone, "rev-parse", "feature-restored"), sha);
        assert.equal(git(clone, "for-each-ref", "refs/fleetfrog/deleted"), "");
      }),
    ),
  );

  test(
    "deletes the branches that haven't moved and reports the one that has",
    testEffect(() =>
      Effect.gen(function* () {
        const { run, clone } = yield* setUp({ allowedTiers: ["git", "cleanup"] });

        git(clone, "branch", "stale");
        git(clone, "branch", "moved");

        const shown = git(clone, "rev-parse", "moved");

        git(clone, "commit", "-q", "--allow-empty", "-m", "Newer");
        git(clone, "branch", "-f", "moved", "HEAD");

        assert.match(
          yield* run({
            _tag: "DeleteBranches",
            path: clone,
            branches: [
              { name: "stale", sha: git(clone, "rev-parse", "stale") },
              { name: "moved", sha: shown },
            ],
          }),
          {
            outcome: {
              _tag: "Succeeded",
              result: {
                _tag: "BranchesDeleted",
                branches: 1,
                skipped: [{ branch: "moved", reason: { _tag: "BranchChanged", branch: "moved" } }],
              },
            },
          },
        );
        assert.equal(git(clone, "branch", "--list", "stale", "moved"), "moved");
      }),
    ),
  );

  test(
    "won't delete the checked-out branch",
    testEffect(() =>
      Effect.gen(function* () {
        const { run, clone } = yield* setUp({ allowedTiers: ["git", "cleanup"] });

        git(clone, "switch", "-q", "-c", "current");

        assert.match(
          yield* run({
            _tag: "DeleteBranches",
            path: clone,
            branches: [{ name: "current", sha: git(clone, "rev-parse", "current") }],
          }),
          {
            outcome: { _tag: "Skipped", reason: { _tag: "BranchCheckedOut", branch: "current" } },
          },
        );
      }),
    ),
  );

  test(
    "archives a checkout with its worktrees, inside and out, and brings them back",
    testEffect(() =>
      Effect.gen(function* () {
        const { run, discover, reportedPaths, clone, root } = yield* setUp(withCleanup, "Archive");
        const outside = path.join(root, "projects", "clone-feature");
        const nested = path.join(clone, "worktrees", "fix");
        const archived = path.join(root, "Archive", "clone");

        git(clone, "worktree", "add", "-q", "-b", "feature", outside);
        git(clone, "worktree", "add", "-q", "-b", "fix", nested);
        yield* discover;

        assert.match(yield* run({ _tag: "Archive", path: clone }), {
          outcome: {
            _tag: "Succeeded",
            result: {
              _tag: "Archived",
              path: archived,
              worktrees: [{ from: outside, to: path.join(root, "Archive", "clone-feature") }],
            },
          },
        });

        assert.equal(
          git(path.join(root, "Archive", "clone-feature"), "branch", "--show-current"),
          "feature",
        );
        assert.equal(
          git(path.join(archived, "worktrees", "fix"), "branch", "--show-current"),
          "fix",
        );

        const everyArchived = [
          archived,
          path.join(archived, "worktrees", "fix"),
          path.join(root, "Archive", "clone-feature"),
        ].toSorted();

        assert.deepEqual(reportedPaths(), everyArchived);
        yield* discover;
        assert.deepEqual(reportedPaths(), everyArchived);
        assert.match(yield* run({ _tag: "Unarchive", path: archived }, runIds.second), {
          outcome: {
            _tag: "Succeeded",
            result: { _tag: "Unarchived", path: clone, worktrees: [{ to: outside }] },
          },
        });
        assert.equal(git(outside, "branch", "--show-current"), "feature");
        assert.equal(git(nested, "branch", "--show-current"), "fix");
        assert.notContains(git(clone, "worktree", "list", "--porcelain"), "prunable");
        assert.deepEqual(reportedPaths(), [clone, outside, nested].toSorted());
      }),
    ),
  );

  test(
    "adds a number to an archive place that's taken or shared",
    testEffect(() =>
      Effect.gen(function* () {
        const { run, clone, root } = yield* setUp(withCleanup, "Archive");

        git(clone, "worktree", "add", "-q", "-b", "a", path.join(root, "one", "shared"));
        git(clone, "worktree", "add", "-q", "-b", "b", path.join(root, "two", "shared"));
        mkdirSync(path.join(root, "Archive", "clone"), { recursive: true });

        assert.match(yield* run({ _tag: "Archive", path: clone }), {
          outcome: {
            _tag: "Succeeded",
            result: {
              _tag: "Archived",
              path: path.join(root, "Archive", "clone-2"),
              worktrees: [
                { to: path.join(root, "Archive", "shared") },
                { to: path.join(root, "Archive", "shared-2") },
              ],
            },
          },
        });
        assert.equal(git(path.join(root, "Archive", "shared-2"), "branch", "--show-current"), "b");
      }),
    ),
  );

  test(
    "removes a worktree after keeping its commits and changes in the trash",
    testEffect(() =>
      Effect.gen(function* () {
        const { run, clone, root, inspectWorktree } = yield* setUp(withCleanup);
        const detached = path.join(root, "detached");
        const secrets = path.join(root, "secrets");

        git(clone, "worktree", "add", "-q", "--detach", detached);
        git(detached, "commit", "-q", "--allow-empty", "-m", "Only here");
        git(clone, "worktree", "add", "-q", "-b", "secrets", secrets);
        writeFileSync(path.join(clone, ".git", "info", "exclude"), ".env\nnode_modules/\n");
        writeFileSync(path.join(secrets, ".env"), "SECRET=1\n");
        writeFileSync(path.join(secrets, "notes.txt"), "work in progress\n");

        const lonely = yield* inspectWorktree(clone, detached);
        const withSecrets = yield* inspectWorktree(clone, secrets);

        assert.match(lonely, { unreachableCommits: 1, changedFiles: 0 });
        assert.match(withSecrets, {
          untrackedFiles: 1,
          ignored: { total: 1, items: [{ path: ".env" }] },
        });
        assert.match(
          yield* run({
            _tag: "RemoveWorktree",
            path: clone,
            worktree: detached,
            fingerprint: lonely.fingerprint,
            discardChanges: false,
          }),
          {
            outcome: { _tag: "Succeeded", result: { _tag: "WorktreeRemoved", savedCommits: 1 } },
          },
        );
        assert.match(
          git(clone, "for-each-ref", "--format=%(refname)", "refs/fleetfrog/deleted/"),
          /\/detached-[0-9a-f]{7}$/,
        );

        writeFileSync(path.join(secrets, "later.txt"), "more\n");
        assert.match(
          yield* run(
            {
              _tag: "RemoveWorktree",
              path: clone,
              worktree: secrets,
              fingerprint: withSecrets.fingerprint,
              discardChanges: false,
            },
            runIds.second,
          ),
          { outcome: { _tag: "Skipped", reason: { _tag: "ChangedSinceInspection" } } },
        );
        assert.equal(existsSync(secrets), true);
      }),
    ),
  );

  test(
    "discards a worktree's changes into the trash instead of stashing when asked",
    testEffect(() =>
      Effect.gen(function* () {
        const { run, clone, root, inspectWorktree } = yield* setUp(withCleanup);
        const feature = path.join(root, "feature");

        git(clone, "worktree", "add", "-q", "-b", "feature", feature);
        writeFileSync(path.join(feature, "notes.txt"), "work in progress\n");

        const inspection = yield* inspectWorktree(clone, feature);

        assert.match(
          yield* run({
            _tag: "RemoveWorktree",
            path: clone,
            worktree: feature,
            fingerprint: inspection.fingerprint,
            discardChanges: true,
          }),
          {
            outcome: {
              _tag: "Succeeded",
              result: { _tag: "WorktreeRemoved", stashedFiles: 0, discardedFiles: 1 },
            },
          },
        );
        assert.equal(existsSync(feature), false);
        assert.equal(git(clone, "stash", "list"), "");
        assert.contains(
          git(clone, "for-each-ref", "--format=%(contents:subject)", "refs/fleetfrog/stashes"),
          "Discarded from FleetFrog before removing the worktree",
        );
      }),
    ),
  );

  test(
    "deletes the default branch when it isn't checked out",
    testEffect(() =>
      Effect.gen(function* () {
        const { run, clone } = yield* setUp(withCleanup);

        git(clone, "switch", "-q", "-c", "elsewhere");

        assert.match(
          yield* run({
            _tag: "DeleteBranches",
            path: clone,
            branches: [{ name: "main", sha: git(clone, "rev-parse", "main") }],
          }),
          {
            outcome: { _tag: "Succeeded", result: { _tag: "BranchesDeleted", branches: 1 } },
          },
        );
      }),
    ),
  );

  test(
    "removes worktrees left behind by a moved checkout, stashing one's changes",
    testEffect(() =>
      Effect.gen(function* () {
        const { root } = yield* setUp(withCleanup);
        const main = path.join(root, "projects", "main");
        const broken = path.join(root, "projects", "broken");
        const dirty = path.join(root, "projects", "dirty");

        git(
          root,
          "clone",
          "-q",
          path.join(root, "upstream"),
          path.join(root, "projects", "before"),
        );
        git(path.join(root, "projects", "before"), "worktree", "add", "-q", "-b", "broken", broken);
        git(path.join(root, "projects", "before"), "worktree", "add", "-q", "-b", "dirty", dirty);
        writeFileSync(path.join(dirty, "notes.txt"), "work in progress\n");
        renameSync(path.join(root, "projects", "before"), main);

        const location = Option.getOrThrow(yield* locateCheckout(main));

        const harness = yield* makeHarness({
          roots: [path.join(root, "projects")],
          archiveFolder: null,
          trashDirectory: path.join(root, "trash"),
          policy: withCleanup,
        });

        assert.deepEqual(
          (yield* readLinkedWorktrees(location)).map(({ path: worktree, state }) => [
            worktree,
            state,
          ]),
          [
            [broken, "Broken"],
            [dirty, "Broken"],
          ],
        );

        const remove = Effect.fn(function* (worktree: string, runId: RunId) {
          const { fingerprint } = yield* harness.inspectWorktree(main, worktree);

          return yield* harness.run(
            { _tag: "RemoveWorktree", path: main, worktree, fingerprint, discardChanges: false },
            runId,
          );
        });

        assert.match(yield* remove(broken, runIds.first), {
          outcome: { _tag: "Succeeded", result: { _tag: "WorktreeRemoved", stashedFiles: 0 } },
        });
        assert.match(yield* remove(dirty, runIds.second), {
          outcome: { _tag: "Succeeded", result: { _tag: "WorktreeRemoved", stashedFiles: 1 } },
        });
        assert.equal(existsSync(broken) || existsSync(dirty), false);
        assert.equal(git(main, "branch", "--list", "broken"), "broken");
        assert.contains(git(main, "stash", "list"), `removing the worktree at ${dirty}`);
      }),
    ),
  );

  test(
    "drops stashes into the trash and restores them with their messages",
    testEffect(() =>
      Effect.gen(function* () {
        const { run, clone } = yield* setUp(withCleanup);

        for (const message of ["first idea", "second idea"]) {
          writeFileSync(path.join(clone, "readme.md"), `${message}\n`);
          git(clone, "stash", "push", "-q", "-m", message);
        }

        const sha = git(clone, "rev-parse", "stash@{1}");

        writeFileSync(path.join(clone, "readme.md"), "third idea\n");
        git(clone, "stash", "push", "-q", "-m", "third idea");

        assert.match(
          yield* run({ _tag: "DropStashes", path: clone, stashes: [{ index: 1, sha }] }),
          {
            outcome: { _tag: "Succeeded", result: { _tag: "StashesDropped", stashes: 1 } },
          },
        );
        assert.equal(
          git(clone, "stash", "list", "--format=%s"),
          "On main: third idea\nOn main: second idea",
        );

        const ref = git(clone, "for-each-ref", "--format=%(refname)", "refs/fleetfrog/stashes");

        assert.match(
          yield* run(
            { _tag: "Restore", target: { _tag: "Stash", path: clone, ref } },
            runIds.second,
          ),
          { outcome: { _tag: "Succeeded", result: { _tag: "Restored" } } },
        );
        assert.equal(
          git(clone, "stash", "list", "--format=%s"),
          "On main: first idea\nOn main: third idea\nOn main: second idea",
        );
      }),
    ),
  );

  test(
    "finds unpushed commits and ignored files, telling caches apart",
    testEffect(() =>
      Effect.gen(function* () {
        const { inspect, clone } = yield* setUp(withCleanup);

        writeFileSync(path.join(clone, ".gitignore"), ".env\nnode_modules/\n.next-e2e/\n");
        git(clone, "add", ".gitignore");
        git(clone, "commit", "-q", "-m", "Ignore things");
        writeFileSync(path.join(clone, ".env"), "SECRET=1\n");
        mkdirSync(path.join(clone, "node_modules", "left-pad"), { recursive: true });
        writeFileSync(path.join(clone, "node_modules", "left-pad", "index.js"), "\n");
        mkdirSync(path.join(clone, ".next-e2e"));
        writeFileSync(path.join(clone, ".next-e2e", "build-manifest.json"), "{}\n");

        const inspection = yield* inspect(clone);

        assert.equal(inspection.remote._tag, "Fetched");
        assert.equal(inspection.unpushedCommits, 1);
        assert.deepEqual(inspection.unpushedBranches, [{ name: "main", commits: 1 }]);
        assert.deepEqual(
          inspection.ignored.items.map(({ path: entry }) => entry),
          [".env"],
        );
        assert.deepEqual(inspection.caches.map(({ path: entry }) => entry).toSorted(), [
          ".next-e2e/",
          "node_modules/",
        ]);
        assert.equal(nothingUnique(inspection), false);
      }),
    ),
  );

  test(
    "counts commits only a detached HEAD holds, and tags no remote has",
    testEffect(() =>
      Effect.gen(function* () {
        const { inspect, clone } = yield* setUp(withCleanup);

        git(clone, "tag", "local-only");
        git(clone, "switch", "-q", "--detach");
        git(clone, "commit", "-q", "--allow-empty", "-m", "Experiment");

        const inspection = yield* inspect(clone);

        assert.equal(inspection.unpushedCommits, 1);
        assert.equal(inspection.unpushedTags, 1);
        assert.equal(nothingUnique(inspection), false);
      }),
    ),
  );

  test(
    "moves a checkout to the trash with its worktree but not its caches, and back",
    testEffect(() =>
      Effect.gen(function* () {
        const { run, inspect, discover, reportedPaths, clone, root } = yield* setUp(withCleanup);
        const worktree = path.join(root, "projects", "clone-feature");

        git(clone, "worktree", "add", "-q", "-b", "feature", worktree);
        yield* discover;

        writeFileSync(path.join(clone, ".git", "info", "exclude"), "node_modules/\n");
        mkdirSync(path.join(clone, "node_modules", "left-pad"), { recursive: true });
        writeFileSync(path.join(clone, "node_modules", "left-pad", "index.js"), "\n");

        const { fingerprint } = yield* inspect(clone);

        assert.match(yield* run({ _tag: "Trash", path: clone, fingerprint, removeCaches: true }), {
          outcome: { _tag: "Succeeded", result: { _tag: "Trashed" } },
        });
        assert.equal(existsSync(clone), false);
        assert.deepEqual(reportedPaths(), []);

        const [item] = yield* listTrash(path.join(root, "trash"));

        assert.equal(item?.originalPath, clone);
        assert.deepEqual(
          item?.worktrees.map(({ originalPath }) => originalPath),
          [worktree],
        );
        assert.match(
          yield* run(
            {
              _tag: "Restore",
              target: { _tag: "Checkout", id: item?.id ?? TrashId.make(randomUUID()) },
            },
            runIds.second,
          ),
          {
            outcome: { _tag: "Succeeded", result: { _tag: "Restored", path: clone } },
          },
        );
        assert.equal(git(clone, "status", "--porcelain"), "");
        assert.equal(git(worktree, "branch", "--show-current"), "feature");
        assert.deepEqual(yield* listTrash(path.join(root, "trash")), []);
        assert.deepEqual(reportedPaths(), [clone, worktree]);
      }),
    ),
  );

  test(
    "empties a checkout out of the trash for good",
    testEffect(() =>
      Effect.gen(function* () {
        const { run, inspect, clone, root } = yield* setUp(withCleanup);
        const { fingerprint } = yield* inspect(clone);

        yield* run({ _tag: "Trash", path: clone, fingerprint, removeCaches: false });

        const [item] = yield* listTrash(path.join(root, "trash"));

        assert.match(
          yield* run(
            {
              _tag: "Purge",
              target: { _tag: "Checkout", id: item?.id ?? TrashId.make(randomUUID()) },
            },
            runIds.second,
          ),
          { outcome: { _tag: "Succeeded", result: { _tag: "Purged" } } },
        );
        assert.deepEqual(yield* listTrash(path.join(root, "trash")), []);
        assert.equal(existsSync(clone), false);
      }),
    ),
  );

  test(
    "leaves a checkout alone when it changed after it was inspected",
    testEffect(() =>
      Effect.gen(function* () {
        const { run, inspect, clone } = yield* setUp(withCleanup);
        const { fingerprint } = yield* inspect(clone);

        writeFileSync(path.join(clone, "notes.txt"), "new work\n");

        assert.match(yield* run({ _tag: "Trash", path: clone, fingerprint, removeCaches: false }), {
          outcome: { _tag: "Skipped", reason: { _tag: "ChangedSinceInspection" } },
        });
        assert.equal(existsSync(clone), true);
      }),
    ),
  );

  test(
    "deletes for good only a checkout whose work is all on its remote",
    testEffect(() =>
      Effect.gen(function* () {
        const { run, inspect, clone } = yield* setUp(withCleanup);

        writeFileSync(path.join(clone, ".git", "info", "exclude"), ".env\n");
        writeFileSync(path.join(clone, ".env"), "SECRET=1\n");

        const withSecret = yield* inspect(clone);

        assert.match(
          yield* run({
            _tag: "Delete",
            path: clone,
            fingerprint: withSecret.fingerprint,
            discardUniqueWork: false,
          }),
          { outcome: { _tag: "Skipped", reason: { _tag: "UniqueWork" } } },
        );
        assert.equal(existsSync(clone), true);

        rmSync(path.join(clone, ".env"));

        const clean = yield* inspect(clone);

        assert.equal(nothingUnique(clean), true);
        assert.match(
          yield* run(
            {
              _tag: "Delete",
              path: clone,
              fingerprint: clean.fingerprint,
              discardUniqueWork: false,
            },
            runIds.second,
          ),
          { outcome: { _tag: "Succeeded", result: { _tag: "Deleted" } } },
        );
        assert.equal(existsSync(clone), false);
      }),
    ),
  );

  test(
    "deletes unique work and linked worktrees for good once that's accepted",
    testEffect(() =>
      Effect.gen(function* () {
        const { run, clone, root, inspect } = yield* setUp(withCleanup);
        const worktree = path.join(root, "feature");

        git(clone, "worktree", "add", "-q", "-b", "feature", worktree);
        writeFileSync(path.join(clone, "notes.txt"), "only here\n");

        const inspection = yield* inspect(clone);

        assert.equal(nothingUnique(inspection), false);
        assert.match(
          yield* run({
            _tag: "Delete",
            path: clone,
            fingerprint: inspection.fingerprint,
            discardUniqueWork: true,
          }),
          { outcome: { _tag: "Succeeded", result: { _tag: "Deleted" } } },
        );
        assert.equal(existsSync(clone) || existsSync(worktree), false);
      }),
    ),
  );

  test(
    "won't delete a branch that is part-way through a rebase",
    testEffect(() =>
      Effect.gen(function* () {
        const { run, clone } = yield* setUp(withCleanup);

        writeFileSync(path.join(clone, "readme.md"), "main\n");
        git(clone, "commit", "-q", "-am", "Main");
        git(clone, "switch", "-q", "-c", "topic", "HEAD~1");
        writeFileSync(path.join(clone, "readme.md"), "topic\n");
        git(clone, "commit", "-q", "-am", "Topic");

        const sha = git(clone, "rev-parse", "topic");

        assert.throws(() => git(clone, "rebase", "-q", "main"), /could not apply/);
        assert.match(
          yield* run({ _tag: "DeleteBranches", path: clone, branches: [{ name: "topic", sha }] }),
          {
            outcome: { _tag: "Skipped", reason: { _tag: "BranchCheckedOut", branch: "topic" } },
          },
        );
        assert.equal(git(clone, "rev-parse", "topic"), sha);
      }),
    ),
  );
});
