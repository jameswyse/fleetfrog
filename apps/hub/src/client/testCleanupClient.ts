import { Effect } from "effect";
import { assert } from "ubqtest";

import { hubVersion } from "../hubBuild.ts";
import { adminClient, startInspection } from "./testFleetClient.ts";

import type { ActionOutcome, AgentCapabilities } from "@fleetfrog/protocol/domain/action";
import type { GitStatus } from "@fleetfrog/protocol/domain/checkout";
import type { InspectionResult } from "@fleetfrog/protocol/domain/trash";

export const done: ActionOutcome = {
  _tag: "Succeeded",
  result: { _tag: "Trashed", freedBytes: 0 },
};

export const none = { items: [], total: 0 };

export const foundNames = {
  commits: 3,
  changed: none,
  untracked: none,
  stashes: { items: ["Half a trellis"], total: 1 },
  unpushedTags: none,
  commitsOnNoBranch: none,
  deletedBranches: none,
  droppedStashes: { items: ["Old fence"], total: 1 },
};

export const inspected: InspectionResult = {
  _tag: "Inspected",
  inspection: {
    fingerprint: "machine-secret",
    sizeBytes: 9000,
    remote: { _tag: "Fetched" },
    unpushedBranches: [{ name: "grafting", commits: 3 }],
    unpushedCommits: 3,
    unpushedTags: 0,
    operation: null,
    submodules: 0,
    stashes: 1,
    changedFiles: 0,
    untrackedFiles: 0,
    ignored: { items: [{ path: ".env", sizeBytes: 10 }], total: 1 },
    caches: [{ path: "node_modules", sizeBytes: 4000 }],
    linkedWorktrees: 1,
    brokenWorktrees: 0,
    deletionProblem: null,
    names: foundNames,
  },
};

export const makeCleanupClient = Effect.fnUntraced(function* (
  extra: Partial<AgentCapabilities> = {},
) {
  const client = yield* adminClient({
    allowedTiers: ["git", "cleanup"],
    measuresDiskUse: true,
    checksCleanup: true,
    clearsRebuildable: true,
    sharedArchive: true,
    deletesArchives: true,
    ...extra,
  });

  const { hub, machineId, setRoots, next } = client;
  const { now } = hub;

  const git: GitStatus = {
    head: { _tag: "Branch", name: "main", upstream: null },
    operation: null,
    lastCommit: null,
    changed: none,
    untracked: none,
    stashes: {
      items: [{ index: 0, sha: "b2", message: "Half a trellis" }],
      total: 1,
    },
    branches: {
      items: [
        {
          name: "grafting",
          upstream: null,
          tip: {
            sha: "a1",
            subject: "Graft the pear",
            committedAt: now,
            merged: false,
            pushed: false,
            localCommits: 3,
          },
        },
      ],
      total: 1,
    },
    defaultBranch: "main",
    deletedBranches: none,
    droppedStashes: {
      items: [
        {
          ref: "refs/fleetfrog/stashes/c3",
          sha: "c3",
          message: "Old fence",
          droppedAt: now,
        },
      ],
      total: 1,
    },
    worktrees: [{ path: "/elsewhere/pruning", branch: "pruning", state: "Present" }],
    lastFetchedAt: null,
  };

  const setAgentVersion = Effect.fnUntraced(function* (agentVersion: string) {
    const { info } = yield* hub.machines.find(machineId);
    yield* hub.machines.recordConnection({ machineId, info: { ...info, agentVersion } });
    yield* hub.feed.invalidate;
  });

  yield* setAgentVersion(hubVersion);
  yield* setRoots(["/private-path"]);
  yield* hub.machines.setArchiveFolder({ machineId, folder: "/archive" });
  const [base] = (yield* hub.checkouts.onMachine(machineId)).values();
  assert(base);
  const copy = { ...base, status: { _tag: "Read" as const, git } };
  const sibling = { ...copy, path: "/private-path/shed", directoryName: "shed" };

  const report = (...changed: ReadonlyArray<typeof base>) =>
    hub.checkouts
      .apply({ machineId, changed, removedPaths: [] })
      .pipe(Effect.andThen(hub.feed.invalidate));

  yield* report(copy);

  const finish = Effect.fnUntraced(function* (outcome: ActionOutcome) {
    const { runId, request } = yield* next("RunAction");
    yield* hub.agent.ReportAction(
      { runId, update: { _tag: "Finished", outcome, output: [] } },
      hub.asMachine,
    );

    return request;
  });

  const inspect = Effect.fnUntraced(function* (result: InspectionResult, path?: string) {
    const id = yield* startInspection(client, path);
    const { requestId } = yield* next("Inspect");
    yield* hub.agent.ReportInspection({ requestId, result }, hub.asMachine);
    yield* client.list("inspection", id);

    return id;
  });

  return { ...client, git, copy, sibling, report, finish, inspect, setAgentVersion };
});

export const cleanupClient = makeCleanupClient();

export const batchOf = Effect.fnUntraced(function* (
  { list }: Pick<Effect.Success<typeof cleanupClient>, "list">,
  { batchId }: { readonly batchId?: string },
) {
  assert(batchId);

  return yield* list("batch", batchId);
});
