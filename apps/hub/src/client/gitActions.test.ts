import { Effect, Option, Stream, type Schema } from "effect";
import { assert, test } from "ubqtest";

import { repositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { fleetClient } from "./testFleetClient.ts";

import type { GitStatus } from "@fleetfrog/protocol/domain/checkout";

const none = { items: [], total: 0 };

const git: GitStatus = {
  head: {
    _tag: "Branch",
    name: "main",
    upstream: { name: "origin/main", ahead: 0, behind: 1, gone: false },
  },
  operation: null,
  lastCommit: null,
  changed: none,
  untracked: none,
  stashes: none,
  branches: { items: [{ name: "feature", tip: null, upstream: null }], total: 1 },
  defaultBranch: "main",
  deletedBranches: none,
  droppedStashes: none,
  worktrees: [],
  lastFetchedAt: null,
};

const setup = Effect.gen(function* () {
  const client = yield* fleetClient;
  const { hub, machineId, grant } = client;
  const [base] = (yield* hub.checkouts.onMachine(machineId)).values();
  assert(base);

  const copy = {
    ...base,
    originUrl: "https://example.test/orchard.git",
    status: { _tag: "Read", git } as const,
  };

  const target = repositoryKey(copy.identity);
  const selected = { machineId, path: copy.path, repositoryKey: target };

  const agent = (checksGitState: boolean) => ({
    machineId,
    capabilities: {
      allowedTiers: ["git"] as const,
      updatesItself: false,
      policyReadable: true,
      checksGitState,
    },
  });

  yield* hub.checkouts.apply({ machineId, changed: [copy], removedPaths: [] });
  yield* hub.machines.rename({ machineId, customName: "Lab" });
  yield* hub.machines.setDiscoveryRoots({ machineId, roots: ["/work"] });
  const commands = yield* hub.agents.connect(agent(true));
  yield* hub.feed.invalidate;

  const run = (action: string, revision: string, input: Schema.JsonObject) =>
    grant.client("Act", { action, revision, input });

  const next = commands.pipe(
    Stream.filter((c) => c._tag === "RunAction"),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  );

  return { ...client, commands, copy, target, selected, agent, run, next };
});

test(
  "an older agent gets no file-changing command and the hint names the machine",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, agent, grant, target, run, selected } = yield* setup;
      yield* hub.agents.connect(agent(false)).pipe(Effect.asVoid);
      yield* hub.agents.advertise(agent(true));
      yield* hub.feed.invalidate;
      const page = yield* grant.client("Actions", { area: "pull", target });
      assert(page.revision);
      const input = { target, targets: [selected] };
      const failure = yield* Effect.flip(run("Pull", page.revision, input));
      assert(
        failure._tag === "InvalidAction" &&
          failure.reason.includes("Lab") &&
          failure.reason.includes("Update"),
      );
      assert.match(page.current, [{ blocked: failure.reason }]);
    }),
  ),
);

test(
  "pull sends the reviewed upstream and attributes the run to the client",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, owner, grant, target, run, selected, review, next } = yield* setup;
      const input = { target, targets: [selected] };
      const revision = yield* review("pull", target);
      yield* run("Pull", revision, input);
      const sent = yield* next;
      assert.deepEqual(sent.guard, {
        repositoryKey: target,
        branch: "main",
        commit: null,
        upstream: "origin/main",
      });
      assert.deepEqual(sent.request, { _tag: "Pull", repositoryKey: target, path: selected.path });
      const activity = yield* grant.client("Actions", { area: "activity" });
      assert.match(activity.current, {
        partial: true,
        entries: [{ _tag: "Batch", batch: { kind: "Pull" } }],
      });
      assert(!JSON.stringify(activity.current).includes("Workshop"));
      assert.match(yield* hub.readActivity(owner, { filter: { kinds: ["Git"] } }), {
        entries: [{ _tag: "Batch", batch: { kind: "Pull", clientLabel: "Workshop" } }],
      });
    }),
  ),
);

test(
  "a clean pull reviews untracked files and dispatches an empty change guard",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, grant, copy, target, machineId, selected, run, next } = yield* setup;

      const untracked = {
        ...copy,
        path: "/work/untracked",
        status: {
          _tag: "Read" as const,
          git: { ...git, untracked: { total: 1, items: ["draft"] } },
        },
      };

      yield* hub.checkouts.apply({ machineId, changed: [untracked], removedPaths: [] });
      yield* hub.feed.invalidate;

      const { revision, current } = yield* grant.client("Actions", {
        area: "pull",
        target,
        cleanOnly: true,
      });

      assert(revision);
      assert.match(current, [
        { path: selected.path, blocked: null },
        { path: untracked.path, blocked: { _tag: "UncommittedChanges", files: 1 } },
      ]);

      yield* run("Pull", revision, { target, targets: [selected], cleanOnly: true });
      assert.deepEqual((yield* next).guard?.changes, { changed: [], untracked: [] });
    }),
  ),
);

test(
  "a pull batch uses the reviewed subset and rejects duplicate or unrelated targets",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, machineId, copy, review, selected, commands, run } = yield* setup;
      const other = { ...copy, path: "/work/other" };
      yield* hub.checkouts.apply({
        machineId,
        changed: [other, { ...copy, path: "/work/unselected" }],
        removedPaths: [],
      });
      yield* hub.feed.invalidate;
      const target = "all";
      const revision = yield* review("pull", target);

      for (const extra of [
        selected,
        { ...selected, path: "/no" },
        { ...selected, repositoryKey: "remote:example.test/no" },
      ]) {
        assert.equal(
          (yield* Effect.flip(run("Pull", revision, { target, targets: [selected, extra] })))._tag,
          "InvalidAction",
        );
      }

      yield* hub.checkouts.apply({
        machineId,
        changed: [
          {
            ...copy,
            path: "/work/unselected",
            status: {
              _tag: "Read",
              git: {
                ...git,
                lastCommit: {
                  sha: "c".repeat(40),
                  subject: "unrelated",
                  committedAt: copy.scannedAt,
                },
              },
            },
          },
        ],
        removedPaths: [],
      });
      const targets = [selected, { ...selected, path: other.path }];
      const result = yield* run("Pull", revision, { target, targets });
      assert(result.batchId);

      const sent = yield* commands.pipe(
        Stream.filter((c) => c._tag === "RunAction"),
        Stream.take(2),
        Stream.runCollect,
      );

      assert.deepEqual(
        sent.map((c) => c.request),
        targets.map(({ path, repositoryKey: key }) => ({
          _tag: "Pull" as const,
          path,
          repositoryKey: key,
        })),
      );
    }),
  ),
);

test(
  "switch only offers free local branches and never accepts discard or a stale commit",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, machineId, copy, review, target, run, next } = yield* setup;
      const revision = yield* review("switch", target);
      const input = { target, machineId, path: copy.path, branch: "feature" };

      for (const change of [
        { branch: "missing" },
        { discardChanges: true },
        { stashChanges: true },
      ]) {
        assert.equal(
          (yield* Effect.flip(run("Switch", revision, { ...input, ...change })))._tag,
          "InvalidAction",
        );
      }

      yield* hub.checkouts.apply({
        machineId,
        changed: [
          {
            ...copy,
            status: {
              _tag: "Read",
              git: {
                ...git,
                lastCommit: { sha: "b".repeat(40), subject: "new", committedAt: copy.scannedAt },
              },
            },
          },
        ],
        removedPaths: [],
      });
      assert.equal((yield* Effect.flip(run("Switch", revision, input)))._tag, "ActionChanged");
      yield* hub.feed.invalidate;
      yield* run("Switch", yield* review("switch", target), input);
      const sent = yield* next;
      assert.deepEqual(sent.request, {
        _tag: "Switch",
        path: copy.path,
        branch: "feature",
        stashChanges: false,
        discardChanges: false,
      });
      assert.deepEqual(sent.guard, {
        repositoryKey: target,
        branch: "main",
        commit: "b".repeat(40),
      });
    }),
  ),
);

test(
  "switch stashes tracked changes only when requested and guards the reviewed paths",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, copy, machineId, target, run, next, grant } = yield* setup;
      const input = { target, machineId, path: copy.path, branch: "feature" };
      const file = { path: "lid.ts", originalPath: null, staged: "D", unstaged: "." } as const;

      const status = {
        ...git,
        changed: { items: [file], total: 1 },
        untracked: { items: ["lid.ts", "notes"], total: 2 },
      };

      yield* hub.checkouts.apply({
        machineId,
        changed: [{ ...copy, status: { _tag: "Read", git: status } }],
        removedPaths: [],
      });
      yield* hub.feed.invalidate;
      const { revision, current } = yield* grant.client("Actions", { area: "switch", target });
      assert(revision);
      assert.match(current, [{ untrackedReplacements: ["lid.ts"] }]);
      assert.match(yield* Effect.flip(run("Switch", revision, input)), { unavailable: true });
      const { batchId } = yield* run("Switch", revision, { ...input, stashChanges: true });
      assert(batchId);
      const sent = yield* next;
      assert.match(sent.request, { _tag: "Switch", stashChanges: true, discardChanges: false });
      assert.deepEqual(sent.guard?.changes, { changed: [file], untracked: ["lid.ts", "notes"] });
      yield* hub.agent.ReportAction(
        {
          runId: sent.runId,
          update: {
            _tag: "Finished",
            outcome: { _tag: "Failed", message: "Git created a new stash. Private Git error" },
            output: ["Private Git output"],
          },
        },
        hub.asMachine,
      );
      const detail = yield* grant.client("Actions", { area: "batch", target: batchId });
      assert.match(detail.current, {
        recovery: /git stash list.*Stashed from FleetFrog before switching/,
      });
      assert(!JSON.stringify(detail).includes("Private Git"));
    }),
  ),
);

test(
  "stash guards all reported changes and refuses a partial list or changed paths",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, copy, machineId, review, target, run, next } = yield* setup;
      const input = { target, machineId, path: copy.path };

      const changes = (name: string, total: number) =>
        hub.checkouts
          .apply({
            machineId,
            changed: [
              {
                ...copy,
                status: { _tag: "Read", git: { ...git, untracked: { items: [name], total } } },
              },
            ],
            removedPaths: [],
          })
          .pipe(Effect.andThen(hub.feed.invalidate));

      yield* changes("first", 2);
      assert.equal(
        (yield* Effect.flip(run("Stash", yield* review("stash", target), input)))._tag,
        "InvalidAction",
      );
      yield* changes("first", 1);
      const revision = yield* review("stash", target);
      yield* changes("second", 1);
      assert.equal((yield* Effect.flip(run("Stash", revision, input)))._tag, "ActionChanged");
      yield* run("Stash", yield* review("stash", target), input);
      const sent = yield* next;
      assert.deepEqual(sent.request, { _tag: "Stash", path: copy.path });
      assert.deepEqual(sent.guard, {
        repositoryKey: target,
        branch: "main",
        commit: null,
        changes: { changed: [], untracked: ["second"] },
      });
    }),
  ),
);

test(
  "clone reviews a new GitHub source and sends only its HTTPS URL to the chosen machine",
  liveEffect(() =>
    Effect.gen(function* () {
      const { grant, machineId, target: known, run, next } = yield* setup;
      const target = "github:Acme/New.Repo";
      const key = "remote:github.com/acme/new.repo";
      const { revision, current } = yield* grant.client("Actions", { area: "clone", target });
      assert(revision);
      assert.match(current, {
        repositories: [{ name: "Acme/New.Repo", repositoryKey: key, blocked: null }],
      });

      const submit = (source: string, destination = "/work/new") =>
        run("Clone", revision, {
          target,
          clones: [{ machineId, repositoryKey: source, destination }],
        });

      assert.equal((yield* Effect.flip(submit(known)))._tag, "InvalidAction");
      assert.equal((yield* Effect.flip(submit(key, "/other/new")))._tag, "InvalidAction");
      yield* submit(key);
      assert.deepEqual((yield* next).request, {
        _tag: "Clone",
        url: "https://github.com/Acme/New.Repo.git",
        destination: "/work/new",
      });
    }),
  ),
);

test(
  "only an explicit GitHub target offers a new clone source",
  liveEffect(() =>
    Effect.gen(function* () {
      const { grant } = yield* setup;

      for (const target of [
        "remote:github.com/acme/missing",
        "github:other.test/acme/name",
        "github:acme/name?ref=main",
        "github:acme/..",
        "github:acme/name.git",
      ]) {
        const error = yield* Effect.flip(grant.client("Actions", { area: "clone", target }));
        assert.equal(error._tag, "InvalidAction");
      }
    }),
  ),
);

test(
  "clone uses the dashboard source and rejects occupied, hidden, duplicate and unavailable destinations",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, copy, machineId, target, run, review, next } = yield* setup;
      const clone = (destination: string) => ({ machineId, repositoryKey: target, destination });
      yield* hub.checkouts.apply({
        machineId,
        changed: [{ ...copy, path: "/work/existing" }],
        removedPaths: [],
      });
      yield* hub.feed.invalidate;
      const revision = yield* review("clone", target);

      for (const clones of [
        [clone("/work/existing")],
        [clone("/other")],
        [clone("/work/.hidden")],
        [clone("/work/invalid\0path")],
        [clone("/work/repo"), clone("/work/repo/")],
      ]) {
        const invalid = yield* Effect.flip(run("Clone", revision, { target, clones }));
        assert(invalid._tag === "InvalidAction" && !invalid.unavailable);
      }

      const input = { target, clones: [clone("/work/repo")] };
      yield* hub.machines.recordRootStatuses({
        machineId,
        roots: [{ path: "/work", status: "Unavailable" }],
      });
      yield* hub.feed.invalidate;
      assert.equal((yield* Effect.flip(run("Clone", revision, input)))._tag, "ActionChanged");
      const failure = yield* Effect.flip(run("Clone", yield* review("clone", target), input));
      assert(
        failure._tag === "InvalidAction" &&
          failure.unavailable &&
          failure.reason.includes("unavailable"),
      );
      yield* hub.machines.setDiscoveryRoots({ machineId, roots: [] });
      yield* hub.feed.invalidate;
      const unconfigured = yield* review("clone", target);
      assert.match(yield* Effect.flip(run("Clone", unconfigured, input)), {
        _tag: "InvalidAction",
        unavailable: true,
        reason: "Set a repository folder on Lab first.",
      });

      const relative = yield* Effect.flip(
        run("Clone", unconfigured, { target, clones: [clone("relative")] }),
      );

      assert(relative._tag === "InvalidAction" && !relative.unavailable);
      yield* hub.machines.setDiscoveryRoots({ machineId, roots: ["/work"] });
      yield* hub.machines.recordRootStatuses({
        machineId,
        roots: [{ path: "/work", status: "Folder" }],
      });
      yield* hub.feed.invalidate;
      const ready = yield* review("clone", target);
      yield* hub.checkouts.apply({
        machineId,
        changed: [{ ...copy, path: "/work/unrelated" }],
        removedPaths: [],
      });
      yield* run("Clone", ready, input);
      const command = yield* next;
      assert.deepEqual(command.request, {
        _tag: "Clone",
        url: copy.originUrl,
        destination: "/work/repo",
      });
      assert.equal(command.guard, undefined);
    }),
  ),
);

test(
  "a disconnected machine blocks valid Git actions and still rejects bad arguments",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, machineId, target, copy, selected, review, run } = yield* setup;
      const switching = yield* review("switch", target);
      yield* hub.agents.disconnect(machineId);
      yield* hub.feed.invalidate;
      const cloning = yield* review("clone", target);

      const clone = (destination: string) =>
        Effect.flip(
          run("Clone", cloning, {
            target,
            clones: [{ machineId, repositoryKey: target, destination }],
          }),
        );

      const change = (branch: string) =>
        Effect.flip(
          run("Switch", switching, {
            target,
            machineId,
            path: copy.path,
            branch,
          }),
        );

      assert.match(yield* clone("/work/clone"), { _tag: "InvalidAction", unavailable: true });
      assert.match(yield* change("feature"), { _tag: "InvalidAction", unavailable: true });

      const duplicate = run("Pull", yield* review("pull", target), {
        target,
        targets: [selected, selected],
      });

      for (const failure of [
        yield* clone("relative"),
        yield* change("missing"),
        yield* Effect.flip(duplicate),
      ]) {
        assert(failure._tag === "InvalidAction" && !failure.unavailable);
      }
    }),
  ),
);

test(
  "an unplugged checkout makes a reviewed pull unavailable",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, machineId, target, selected, review, run } = yield* setup;
      yield* hub.checkouts.apply({
        machineId,
        changed: [],
        removedPaths: [],
        unavailablePaths: [selected.path],
      });
      yield* hub.feed.invalidate;
      const revision = yield* review("pull", target);
      const failure = yield* Effect.flip(run("Pull", revision, { target, targets: [selected] }));
      assert.match(failure, { _tag: "InvalidAction", unavailable: true });
    }),
  ),
);

test(
  "clone ranks only available sources and dispatches the reviewed URL",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, copy, machineId, target, run, review, next } = yield* setup;
      const paths = ["/work/away", "/work/offline"];
      yield* hub.checkouts.apply({
        machineId,
        changed: paths.map((path) => ({
          ...copy,
          path,
          originUrl: "git@example.test:orchard.git",
        })),
        removedPaths: [],
      });
      yield* hub.checkouts.apply({
        machineId,
        changed: [],
        removedPaths: [],
        unavailablePaths: paths,
      });
      yield* hub.feed.invalidate;
      const destination = "/work/new-orchard";
      const clones = [{ machineId, repositoryKey: target, destination }];
      yield* run("Clone", yield* review("clone", target), { target, clones });
      assert.deepEqual((yield* next).request, { _tag: "Clone", url: copy.originUrl, destination });
    }),
  ),
);

test(
  "cloning several repos uses each reviewed source on the selected machine",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, copy, machineId, target, run, review, commands } = yield* setup;

      const other = {
        ...copy,
        path: "/work/garden",
        identity: { _tag: "Remote", host: "example.test", path: "garden" } as const,
        originUrl: "https://example.test/garden.git",
      };

      yield* hub.checkouts.apply({ machineId, changed: [other], removedPaths: [] });
      yield* hub.feed.invalidate;

      const clones = [
        { machineId, repositoryKey: target, destination: "/work/new-orchard" },
        {
          machineId,
          repositoryKey: repositoryKey(other.identity),
          destination: "/work/new-garden",
        },
      ];

      assert.equal(
        (yield* Effect.flip(run("Clone", yield* review("clone", target), { target, clones })))._tag,
        "InvalidAction",
      );
      yield* run("Clone", yield* review("clone", "all"), { target: "all", clones });

      const sent = yield* commands.pipe(
        Stream.filter((command) => command._tag === "RunAction"),
        Stream.map((command) => command.request),
        Stream.take(2),
        Stream.runCollect,
      );

      assert.deepEqual(
        new Set(sent),
        new Set([
          { _tag: "Clone" as const, url: copy.originUrl, destination: "/work/new-orchard" },
          { _tag: "Clone" as const, url: other.originUrl, destination: "/work/new-garden" },
        ]),
      );
    }),
  ),
);

test(
  "a folder moved into Archive stops being a client target before the next scan",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, machineId, grant, target, run, selected, review } = yield* setup;
      const revision = yield* review("pull", target);
      yield* hub.machines.setArchiveFolder({ machineId, folder: "/private-path" });
      const failure = yield* Effect.flip(run("Pull", revision, { target, targets: [selected] }));
      assert.equal(failure._tag, "InvalidAction");
      yield* hub.feed.invalidate;

      for (const area of ["fetch", "pull", "clone", "switch", "stash"]) {
        assert.equal(
          (yield* Effect.flip(grant.client("Actions", { area, target })))._tag,
          "InvalidAction",
        );
      }
    }),
  ),
);

test(
  "switch says why an operation blocks every branch",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, machineId, grant, target, copy } = yield* setup;
      yield* hub.checkouts.apply({
        machineId,
        changed: [{ ...copy, status: { _tag: "Read", git: { ...git, operation: "bisect" } } }],
        removedPaths: [],
      });
      yield* hub.feed.invalidate;
      const page = yield* grant.client("Actions", { area: "switch", target });
      assert.match(page.current, [
        { blocked: { _tag: "OperationInProgress", operation: "bisect" } },
      ]);
    }),
  ),
);

for (const timing of [
  "changed before planning",
  "changed before dispatch",
  "replaced",
  "unavailable",
  "removed",
]) {
  test(
    "pull continues when one reviewed checkout is " + timing,
    liveEffect(() =>
      Effect.gen(function* () {
        const { hub, machineId, copy, grant, review, selected, next, run, reportDuringDispatch } =
          yield* setup;

        const other = { ...copy, path: "/work/other" };
        yield* hub.checkouts.apply({ machineId, changed: [other], removedPaths: [] });
        yield* hub.feed.invalidate;
        const revision = yield* review("pull", "all");

        const updated = {
          ...copy,
          status: {
            _tag: "Read" as const,
            git: {
              ...git,
              lastCommit: { sha: "d".repeat(40), subject: "new", committedAt: copy.scannedAt },
            },
          },
        };

        const replacement = {
          ...copy,
          identity: { _tag: "Remote" as const, host: "example.test", path: "replacement" },
          originUrl: "https://example.test/replacement.git",
        };

        const report = hub.checkouts.apply({
          machineId,
          changed:
            timing === "replaced" ? [replacement] : timing.startsWith("changed") ? [updated] : [],
          removedPaths: timing === "removed" ? [copy.path] : [],
          unavailablePaths: timing === "unavailable" ? [copy.path] : [],
        });

        const targets = [selected, { ...selected, path: other.path }];
        const pull = run("Pull", revision, { target: "all", targets });

        const result = yield* timing !== "changed before dispatch"
          ? report.pipe(Effect.andThen(pull))
          : reportDuringDispatch(report, pull);

        assert(result.batchId);
        const detail = yield* grant.client("Actions", { area: "batch", target: result.batchId });
        assert.match(detail.current, {
          runs: [
            {
              path: copy.path,
              state: {
                outcome: {
                  _tag: "Skipped",
                  reason: {
                    _tag:
                      timing === "unavailable" ? "CheckoutUnavailable" : "ChangedSinceInspection",
                  },
                },
              },
            },
            { path: other.path, state: { _tag: "Queued" } },
          ],
        });
        assert.deepEqual((yield* next).request, {
          _tag: "Pull",
          repositoryKey: selected.repositoryKey,
          path: other.path,
        });
      }),
    ),
  );
}

test(
  "stash ignores edits in a different worktree of the same repo",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, machineId, copy, review, target, next, run } = yield* setup;

      const dirty = (file: string): GitStatus => ({
        ...git,
        untracked: { items: [file], total: 1 },
      });

      const linked = {
        ...copy,
        path: "/work/linked",
        worktree: { _tag: "Linked", mainPath: copy.path } as const,
      };

      yield* hub.checkouts.apply({
        machineId,
        changed: [{ ...copy, status: { _tag: "Read", git: dirty("mine") } }, linked],
        removedPaths: [],
      });
      yield* hub.feed.invalidate;
      const revision = yield* review("stash", target);
      yield* hub.checkouts.apply({
        machineId,
        changed: [{ ...linked, status: { _tag: "Read", git: dirty("elsewhere") } }],
        removedPaths: [],
      });
      yield* run("Stash", revision, { target, machineId, path: copy.path });
      assert.deepEqual((yield* next).guard?.changes, { changed: [], untracked: ["mine"] });
    }),
  ),
);

test(
  "switch follows a reviewed branch when tips move but refuses a newly offered branch",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, machineId, copy, review, target, next, run } = yield* setup;
      const revision = yield* review("switch", target);

      const tip = {
        sha: "f".repeat(40),
        subject: "updated",
        committedAt: copy.scannedAt,
        merged: false,
        pushed: true,
        localCommits: 0,
      };

      const items = ["feature", "new"].map((name) => ({ name, tip, upstream: null }));
      yield* hub.checkouts.apply({
        machineId,
        changed: [
          {
            ...copy,
            status: { _tag: "Read", git: { ...git, branches: { items, total: items.length } } },
          },
        ],
        removedPaths: [],
      });
      const input = { target, machineId, path: copy.path };
      assert.equal(
        (yield* Effect.flip(run("Switch", revision, { ...input, branch: "new" })))._tag,
        "ActionChanged",
      );
      yield* run("Switch", revision, { ...input, branch: "feature" });
      assert.match((yield* next).request, { _tag: "Switch", branch: "feature" });
    }),
  ),
);

test(
  "clone skips a destination occupied after the batch was planned",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, machineId, copy, grant, review, target, run, reportDuringDispatch } =
        yield* setup;

      const destination = "/work/new-copy";

      const report = hub.checkouts.apply({
        machineId,
        changed: [{ ...copy, path: destination }],
        removedPaths: [],
      });

      const clones = [{ machineId, repositoryKey: target, destination }];

      const result = yield* reportDuringDispatch(
        report,
        run("Clone", yield* review("clone", target), { target, clones }),
      );

      assert(result.batchId);
      const detail = yield* grant.client("Actions", { area: "batch", target: result.batchId });
      assert.match(detail.current, {
        runs: [
          {
            path: destination,
            state: { outcome: { _tag: "Skipped", reason: { _tag: "ChangedSinceInspection" } } },
          },
        ],
      });
    }),
  ),
);

test(
  "a reviewed parked branch is sent only to agents that can fast-forward it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, agent, grant, copy, target, selected, run, review } = yield* setup;
      const sha = "a".repeat(40);
      const upstream = "origin/feature";

      const status = {
        ...git,
        branches: {
          total: 1,
          items: [
            {
              name: "feature",
              tip: {
                sha,
                subject: "Seed",
                committedAt: hub.now,
                merged: false,
                pushed: true,
                localCommits: 0,
              },
              upstream: { name: upstream, ahead: 0, behind: 1, gone: false },
            },
          ],
        },
      };

      const report = (reading: GitStatus) =>
        hub.checkouts
          .apply({
            machineId: selected.machineId,
            changed: [{ ...copy, status: { _tag: "Read", git: reading } }],
            removedPaths: [],
          })
          .pipe(Effect.andThen(hub.feed.invalidate));

      yield* report(status);

      const { repositoryKey: _, ...location } = selected;
      const input = { target, ...location, branch: "feature" };
      const old = yield* review("fast-forward", target);
      const refusal = yield* Effect.flip(run("FastForward", old, input));
      assert(refusal._tag === "InvalidAction" && refusal.reason.includes("Update"));

      const connected = agent(true);

      const commands = yield* hub.agents.connect({
        ...connected,
        capabilities: { ...connected.capabilities, fastForwardsBranches: true },
      });

      yield* hub.feed.invalidate;

      const revision = yield* review("fast-forward", target);
      yield* report({
        ...status,
        worktrees: [{ branch: "feature", path: "/work/linked", state: "Present" }],
      });
      assert.equal((yield* Effect.flip(run("FastForward", revision, input)))._tag, "ActionChanged");

      yield* report(status);
      const current = yield* grant.client("Actions", { area: "fast-forward", target });
      assert(current.revision);
      yield* run("FastForward", current.revision, input);

      const sent = yield* commands.pipe(
        Stream.filter((c) => c._tag === "RunAction"),
        Stream.runHead,
      );

      assert.match(Option.getOrThrow(sent), {
        request: {
          _tag: "FastForward",
          path: selected.path,
          repositoryKey: target,
          branch: { name: "feature", sha },
          upstream,
        },
      });
    }),
  ),
);
