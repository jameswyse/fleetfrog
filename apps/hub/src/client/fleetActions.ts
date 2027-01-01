import { Cache, Effect, Option, Schema, Stream } from "effect";
import { SqlClient } from "effect/sql";

import { HubCommand } from "@fleetfrog/protocol/agent/rpcs";
import {
  ActionChanged,
  InvalidAction,
  fleetAreas,
} from "@fleetfrog/protocol/dashboard/clientActions";
import { CurrentCaller, Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { actionBlocker } from "@fleetfrog/protocol/domain/actionAvailability";
import {
  ActionBatch,
  BatchId,
  RunId,
  batchTier,
  canCancel,
} from "@fleetfrog/protocol/domain/activity";
import { supports } from "@fleetfrog/protocol/domain/agentFeature";
import { clonePath } from "@fleetfrog/protocol/domain/checkout";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { ApprovalAction } from "@fleetfrog/protocol/domain/hubEvent";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import {
  DiskReadings,
  MachineReadings,
  ReadingRange,
} from "@fleetfrog/protocol/domain/machineReading";
import { mayRun, type Role } from "@fleetfrog/protocol/domain/user";

import { ActionDispatcher } from "../actions/actionDispatcher.ts";
import { ActivityStore } from "../activity/activityStore.ts";
import { AuditLog, requesterOf } from "../activity/auditLog.ts";
import { AgentSessions } from "../agents/agentSessions.ts";
import { InspectionRequests } from "../agents/inspectionRequests.ts";
import { inspectSharedArchive } from "../agents/sharedArchives.ts";
import { askForApproval, lockRequests, type Grant } from "../approvals/approvalRequests.ts";
import { ClearRebuildable, buildClearance } from "../approvals/reviewBuildFiles.ts";
import { findDiscard } from "../approvals/reviewDiscard.ts";
import { FleetFeed, type GitFleet } from "../catalogue/fleetFeed.ts";
import { LiveUsage } from "../machines/liveUsage.ts";
import { MachineStore } from "../machines/machineStore.ts";
import { UpdateAgent, agentUpdateActions } from "./agentUpdateActions.ts";
import { readLog, type AuditQuery } from "./auditLog.ts";
import { Inspect, checkoutInspections } from "./checkoutInspections.ts";
import {
  cleanupActions,
  cleanupAreas,
  cleanupInputs,
  isCleanupAction,
  isCleanupArea,
} from "./cleanupActions.ts";
import { MeasureDiskUse, diskUseActions } from "./diskUseActions.ts";
import { ChangeFolder, folderActions } from "./folderActions.ts";
import { ForgetCopy, forgetCopyActions } from "./forgetCopyActions.ts";
import {
  blockedAction,
  changed,
  cloneSources,
  gitAreas,
  gitInputs,
  location,
  matchesReview,
  type Reviewed,
  type Identities,
  originConflict,
  planGit,
  readGit,
  unavailable,
  reportsNoRepositories,
} from "./gitActions.ts";
import { machineRemovalActions, RemoveMachine } from "./machineRemovalActions.ts";
import { revisionOf } from "./settingActions.ts";

import type { CancelTarget } from "@fleetfrog/protocol/dashboard/rpcs";
import type { ActionScope, BatchDetail, BatchRequest } from "@fleetfrog/protocol/domain/activity";
import type { Fleet, Machine } from "@fleetfrog/protocol/domain/fleet";
import type { SharedEvent } from "@fleetfrog/protocol/domain/hubEvent";
import type { SharedArchivePage } from "@fleetfrog/protocol/domain/sharedArchive";

type FleetArea = (typeof fleetAreas)[number];

const adminAreas = [
  "inspect",
  "inspection",
  "inspection-files",
  "disk-use",
  "disk-use-copies",
  "clear-build-files",
  "update-agent",
  "folders",
  "archive",
  "unarchive",
  "share-archive",
  "restore-archive",
  "delete-archive",
  "trash",
  "delete-copy",
  "delete-branches",
  "drop-stashes",
  "remove-worktree",
  "restore",
  "empty-trash",
  "forget",
  "remove-machine",
] as const satisfies ReadonlyArray<FleetArea>;

const isAdminArea = Schema.is(Schema.Literals(adminAreas));

const isApprovalAction = Schema.is(ApprovalAction);

const adminActions: ReadonlySet<string> = new Set([
  "Inspect",
  "MeasureDiskUse",
  "ClearRebuildable",
  "UpdateAgent",
  "ChangeFolder",
  "ForgetCopy",
  "RemoveMachine",
  ...Object.keys(cleanupInputs),
]);

export function fleetAreasFor(role: Role) {
  return fleetAreas.filter((area) =>
    isAdminArea(area) ? role === "admin" : area !== "discard" || mayRun(role, "cleanup"),
  );
}

export const FleetAction = Schema.TaggedUnion({
  ...gitInputs,
  ...cleanupInputs,
  Fetch: {
    input: Schema.Struct({
      target: Schema.NonEmptyString,
      machineId: Schema.optionalKey(MachineId),
      path: Schema.optionalKey(Schema.NonEmptyString),
    }),
  },
  Rescan: { input: Schema.Struct({ machineId: MachineId }) },
  Cancel: { input: Schema.Struct({ batchId: BatchId, runId: Schema.optionalKey(RunId) }) },
  Inspect: { input: Inspect },
  MeasureDiskUse: { input: MeasureDiskUse },
  ClearRebuildable: { input: ClearRebuildable },
  UpdateAgent: { input: UpdateAgent },
  ChangeFolder: { input: ChangeFolder },
  ForgetCopy: { input: ForgetCopy },
  RemoveMachine: { input: RemoveMachine },
});
type FleetAction = typeof FleetAction.Type;

const descriptions = {
  Pull: "Fetch and fast-forward one or more selected checkouts.",
  Clone: "Clone existing repos or a GitHub repo into new folders on selected machines.",
  FastForward: "Fast-forward a local branch that is not checked out.",
  Switch: "Switch a checkout to a local branch without discarding changes.",
  Stash: "Stash tracked and untracked changes in a checkout.",
  Discard:
    "Ask your person to approve discarding the changes in a checkout. They go to the Trash. Nothing changes until your person approves.",
  Fetch: "Fetch once per clone without changing working files.",
  Rescan: "Ask a connected machine to look for repos and changes.",
  Cancel: "Ask to cancel one run or the rest of a batch.",
  Inspect: "Check what only one copy of a repo holds, without changing working files.",
  ClearRebuildable:
    "Ask your person to clear build files and keep the code. Nothing is deleted until they approve.",
  MeasureDiskUse: "Measure repo copies or start or stop measuring the main disk.",
  UpdateAgent: "Update the FleetFrog agent on one or more machines. Each agent restarts.",
  ChangeFolder:
    "Add, create or remove a repo folder, or make it the default. No files are deleted.",
  Archive: "Move one or more copies to the Archive folder on their machine.",
  ShareArchive: "Save an inspected copy to the shared archive and move the original to Trash.",
  DeleteArchive:
    "Ask your person to permanently delete selected saved copies from the shared archive. This skips the Trash and needs approval every time.",
  RestoreArchive: "Restore a verified shared archive to a new folder on a machine.",
  Unarchive: "Move one or more archived copies back.",
  Trash: "Move an inspected copy to the Trash. Deleting its caches needs approval.",
  DeleteCopy:
    "Ask your person to approve deleting an inspected copy for good, skipping the Trash. Nothing changes until your person approves.",
  DeleteBranches: "Move one or more local branches to the Trash on their machine.",
  DropStashes: "Move one or more stashes to the Trash on their machine.",
  RemoveWorktree:
    "Remove an inspected linked worktree and its caches. Its branch stays in the repo. If it holds changes, ignored files or a lock, your person approves it first.",
  Restore: "Put back copies, branches or stashes from the Trash.",
  EmptyTrash:
    "Ask your person to approve deleting items in the Trash for good. Nothing changes until your person approves.",
  ForgetCopy: "Stop listing a copy FleetFrog can't reach. No files are deleted.",
  RemoveMachine:
    "Ask your person to approve removing a machine from FleetFrog. Nothing changes until your person approves.",
};

function inputsFor(action: FleetAction["_tag"]) {
  const { schema, definitions } = Schema.toJsonSchemaDocument(
    FleetAction.cases[action].fields.input,
  );

  return {
    [action]: {
      ...schema,
      description: descriptions[action],
      additionalProperties: false,
      ...(Object.keys(definitions).length && { $defs: definitions }),
    },
  };
}

const invalid = (reason: string) => new InvalidAction({ reason });

const checkBatch = "Give the batch ID as target in the batch area to check each run.";

function machineTarget(machine: Machine) {
  return {
    machineId: machine.id,
    name: machineLabel(machine),
    online: machine.connection._tag === "Online",
  };
}

function machineRevision(machine: Machine) {
  return revisionOf("rescan", [
    machineTarget(machine),
    machine.pairedAt,
    machine.connection,
    machine.features,
    machine.discoveryRoots,
  ]);
}

function fetchTargets(fleet: GitFleet, target: string) {
  const machines = new Map(fleet.machines.map((machine) => [machine.id, machine]));

  const copies = fleet.repositories
    .flatMap(({ key, checkouts }) =>
      checkouts.flatMap(({ machineId, checkout }) => {
        const machine = machines.get(machineId);

        if (!machine || (target !== "all" && target !== key && target !== machineId)) {
          return [];
        }

        const { path, worktree, status, originUrl } = checkout;

        const blocked = checkout.unavailable
          ? unavailable
          : fleet.hasOriginConflict(machineId, checkout)
            ? originConflict
            : actionBlocker(machine, "Fetch");

        const current = {
          repositoryKey: key,
          machineId,
          path,
          worktree,
          blocked,
          ...(status._tag === "Read" && {
            head: status.git.head,
            commit: status.git.lastCommit?.sha ?? null,
          }),
        };

        return [
          {
            current,
            identity: revisionOf("copy", [
              key,
              machineId,
              machine.pairedAt,
              path,
              clonePath(checkout),
              originUrl,
              Boolean(checkout.unavailable),
              blocked === originConflict,
            ]),
          },
        ];
      }),
    )
    .toSorted(
      (a, b) =>
        a.current.machineId.localeCompare(b.current.machineId) ||
        a.current.path.localeCompare(b.current.path),
    );

  return {
    current: copies.map((copy) => copy.current),
    revision: revisionOf("fetch", [target, copies.map((copy) => copy.identity)]),
    identities: new Map(
      copies
        .filter(({ current }) => current.blocked !== originConflict)
        .map(({ current, identity }) => [location(current.machineId, current.path), identity]),
    ),
  };
}

function fetchScope(
  fleet: Fleet,
  input: Extract<FleetAction, { _tag: "Fetch" }>["input"],
  copies: ReturnType<typeof fetchTargets>["current"],
): ActionScope | undefined {
  const { target, machineId, path } = input;

  if (machineId !== undefined || path !== undefined) {
    if (
      machineId === undefined ||
      path === undefined ||
      !copies.some((copy) => copy.machineId === machineId && copy.path === path)
    ) {
      return undefined;
    }

    return { _tag: "Checkout", machineId, path };
  }

  if (target === "all") {
    return { _tag: "All" };
  }

  const machine = fleet.machines.find(({ id }) => id === target);

  if (machine) {
    return { _tag: "Machine", machineId: machine.id };
  }

  const repo = fleet.repositories.find(({ key }) => key === target);

  return repo ? { _tag: "Repository", repositoryKey: repo.key } : undefined;
}

function settledHelp({ batch, runs }: BatchDetail) {
  if (!batch.finishedAt) {
    return "These runs must finish. Check the batch again.";
  }

  const staleInspection =
    (batch.kind === "Trash" || batch.kind === "RemoveWorktree" || batch.kind === "Delete") &&
    runs.some(
      ({ run: { state } }) =>
        state._tag === "Finished" &&
        state.outcome._tag === "Skipped" &&
        state.outcome.reason._tag === "ChangedSinceInspection",
    );

  return staleInspection
    ? "A copy that changed after its inspection was left alone. Inspect it again, check what it holds now, and use the new inspection ID."
    : "The batch has finished. Check each outcome.";
}

function batchPage({ batch, runs }: BatchDetail) {
  const checkStash = runs.some(
    ({ run: { request, state } }) =>
      request._tag === "Switch" &&
      request.stashChanges &&
      state._tag === "Finished" &&
      (state.outcome._tag === "Failed" || state.outcome._tag === "Interrupted"),
  );

  const current = {
    batch: Schema.encodeSync(Schema.toCodecJson(ActionBatch))(batch),
    ...(checkStash && {
      recovery:
        'If Git stashed your tracked changes, run git stash list in the original checkout. Look for "Stashed from FleetFrog before switching".',
    }),
    runs: runs.map(({ run }) => {
      const { id, machineId, machineName, repositoryKey, path, request, state } = run;

      const status =
        state._tag === "Finished"
          ? {
              _tag: state._tag,
              startedAt: state.startedAt?.toJSON() ?? null,
              finishedAt: state.finishedAt.toJSON(),
              outcome:
                state.outcome._tag === "Failed"
                  ? { _tag: "Failed", help: "Check the command output in the dashboard." }
                  : state.outcome,
            }
          : { _tag: state._tag };

      return {
        id,
        machineId,
        machineName,
        repositoryKey,
        path,
        ...((request._tag === "Restore" || request._tag === "Purge") && { item: request.target }),
        state: status,
        canCancel: canCancel(run),
      };
    }),
  };

  return {
    current,
    ...(current.runs.some((run) => run.canCancel)
      ? {
          revision: revisionOf("batch", batch.id),
          inputs: inputsFor("Cancel"),
          help: "Give batchId to cancel the rest, or batchId and runId to cancel one run.",
        }
      : {
          help: settledHelp({ batch, runs }),
        }),
  };
}

export const fleetActions = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const feed = yield* FleetFeed;
  const machines = yield* MachineStore;
  const live = yield* LiveUsage;
  const activity = yield* ActivityStore;
  const dispatcher = yield* ActionDispatcher;
  const sessions = yield* AgentSessions;
  const audit = yield* AuditLog;
  const inspections = yield* checkoutInspections;
  const diskUse = yield* diskUseActions;
  const agentUpdate = yield* agentUpdateActions;
  const folders = yield* folderActions;
  const forgetting = yield* forgetCopyActions;
  const machineRemoval = yield* machineRemovalActions;
  const shared = yield* inspectSharedArchive;
  const { borrowingClones } = yield* InspectionRequests;

  const archiveReviews = yield* Cache.make<
    string,
    Extract<SharedArchivePage, { _tag: "Available" }>,
    ActionChanged
  >({
    capacity: 32,
    timeToLive: "15 minutes",
    lookup: () => Effect.fail(new ActionChanged()),
  });

  const cleanup = cleanupActions(inspections, shared, archiveReviews, borrowingClones);
  const builds = yield* buildClearance;

  const reviews = yield* Cache.make<string, Identities, ActionChanged>({
    capacity: 32,
    timeToLive: "15 minutes",
    lookup: () => Effect.fail(new ActionChanged()),
  });

  const reviewKey = (caller: Grant, action: string, target: string, revision: string) =>
    revisionOf("review", [caller.owner, caller.id, action, target, revision]);

  const reviewFor = (caller: Grant, action: string, target: string, revision: string): Reviewed =>
    Effect.fnUntraced(function* (page) {
      if (page.revision === revision) {
        return page.identities;
      }

      const prior = yield* Cache.getOption(reviews, reviewKey(caller, action, target, revision));

      if (Option.isNone(prior)) {
        return yield* new ActionChanged();
      }

      return prior.value;
    });

  const batch = Effect.fnUntraced(function* (
    caller: Grant,
    target?: string,
    viewer: Grant["owner"] | null = null,
  ) {
    const id = yield* Schema.decodeUnknownEffect(BatchId)(target).pipe(
      Effect.mapError(() => invalid("Give a batch ID from activity.")),
    );

    return yield* activity.batch(id, { role: caller.role, userId: viewer }, false).pipe(
      Effect.map(batchPage),
      Effect.catchTag("BatchNotFound", () => Effect.fail(invalid("Choose a batch from activity."))),
    );
  });

  const read = Effect.fn("Client.readFleetAction")(
    function* (
      caller: Grant,
      area: FleetArea,
      {
        target,
        cleanOnly,
        activity: query,
      }: {
        target: string | undefined;
        cleanOnly: boolean | undefined;
        activity: AuditQuery;
      },
    ) {
      yield* caller.fleetActions;

      const allAccess = Effect.all([caller.fleetActions, caller.settings, caller.history]).pipe(
        sql.withTransaction,
      );

      const fullLog =
        (area === "activity" || area === "batch") &&
        caller.role === "admin" &&
        (yield* allAccess.pipe(
          Effect.as(true),
          Effect.catchTag("Denied", () => Effect.succeed(false)),
        ));

      if (area === "activity") {
        if (target !== undefined) {
          return yield* invalid(
            "Omit target for recent activity. Use the batch area with a batch ID for details.",
          );
        }

        return yield* readLog(activity, caller, query, fullLog, checkBatch).pipe(
          Effect.tap(() => (fullLog ? Effect.asVoid(allAccess) : Effect.void)),
        );
      }

      if (area === "batch") {
        return yield* batch(caller, target, fullLog ? caller.owner : null).pipe(
          Effect.tap(() => (fullLog ? Effect.asVoid(allAccess) : Effect.void)),
        );
      }

      if (
        area === "pull" ||
        area === "fast-forward" ||
        area === "switch" ||
        area === "clone" ||
        area === "stash" ||
        area === "discard"
      ) {
        const fleet = yield* feed.git(caller.role);

        if (target === undefined) {
          return {
            current: fleet.repositories.map(({ key, name, label }) => ({ key, name, label })),
            help:
              area === "pull"
                ? "Give a repo key, machine ID or all to review checkouts."
                : area === "clone"
                  ? "Give a repo key or all for existing repos. Use github:owner/repo to clone from GitHub over HTTPS, even without a local copy."
                  : "Give a repo key to review its checkouts.",
          };
        }

        const action = gitAreas[area];
        const page = readGit(fleet, action, target, cleanOnly);

        if (!page) {
          return yield* invalid(
            area === "clone"
              ? "Choose a listed repo, all or github:owner/repo."
              : "Choose a listed target with active checkouts.",
          );
        }

        const { identities, ...result } = page;
        yield* Cache.set(reviews, reviewKey(caller, action, target, page.revision), identities);

        return { ...result, inputs: inputsFor(action) };
      }

      if (isCleanupArea(area)) {
        const page = yield* cleanup.read(caller, yield* feed.current(caller.role), area, target);

        if (target === undefined || !("revision" in page)) {
          return page;
        }

        const { identities, blocked: _, ...result } = page;
        const action = cleanupAreas[area];
        yield* Cache.set(reviews, reviewKey(caller, action, target, page.revision), identities);

        return { ...result, inputs: inputsFor(action) };
      }

      if (area === "inspect") {
        const page = yield* inspections.readCopies(caller, target);

        return "revision" in page ? { ...page, inputs: inputsFor("Inspect") } : page;
      }

      if (area === "inspection" || area === "inspection-files") {
        return yield* inspections.readInspection(
          caller,
          target,
          area === "inspection" ? "counts" : "names",
        );
      }

      if (area === "update-agent" && target !== undefined) {
        const { identities, ...page } = yield* agentUpdate.read(caller, target);

        yield* Cache.set(
          reviews,
          reviewKey(caller, "UpdateAgent", target, page.revision),
          identities,
        );

        return { ...page, inputs: inputsFor("UpdateAgent") };
      }

      if (area === "fetch") {
        const fleet = yield* feed.git(caller.role);

        if (target === undefined) {
          return {
            current: fleet.repositories.map(({ key, name, label }) => ({ key, name, label })),
            help: "Give a repo key, machine ID or all as target to review the copies to fetch.",
          };
        }

        const page = fetchTargets(fleet, target);

        if (!page.current.length) {
          return yield* invalid("Choose a repo or machine with active checkouts.");
        }

        yield* Cache.set(
          reviews,
          reviewKey(caller, "Fetch", target, page.revision),
          page.identities,
        );

        return {
          current: page.current,
          revision: page.revision,
          inputs: inputsFor("Fetch"),
          help: "Use the same target. To fetch just one clone, also give its machineId and path. Unavailable copies are skipped.",
        };
      }

      const fleet = yield* area === "clear-build-files"
        ? feed.git(caller.role)
        : feed.current(caller.role);

      if (target === undefined) {
        return {
          current: fleet.machines.map(machineTarget),
          help:
            area === "update-agent"
              ? "Give a machine ID, or all for every agent behind the hub, as target."
              : "Give a machine ID as target. For readings choose live, hour, day, week or disks as the area.",
        };
      }

      const machine = fleet.machines.find(({ id }) => id === target);

      if (!machine) {
        return yield* invalid("Choose a machine ID from the rescan area.");
      }

      const machineId = machine.id;

      if (area === "folders") {
        return { ...folders.read(fleet, machine), inputs: inputsFor("ChangeFolder") };
      }

      if (area === "forget") {
        return { ...forgetting.read(fleet, machine), inputs: inputsFor("ForgetCopy") };
      }

      if (area === "remove-machine") {
        return { ...machineRemoval.read(fleet, machineId), inputs: inputsFor("RemoveMachine") };
      }

      if (area === "disk-use") {
        return {
          ...(yield* diskUse.read(fleet, machine)),
          inputs: inputsFor("MeasureDiskUse"),
        };
      }

      if (area === "clear-build-files") {
        const { identities, ...page } = yield* builds.list(fleet, machineId);
        yield* Cache.set(
          reviews,
          reviewKey(caller, "ClearRebuildable", machineId, page.revision),
          identities,
        );

        return { ...page, inputs: inputsFor("ClearRebuildable") };
      }

      if (area === "disk-use-copies") {
        return yield* diskUse.readCopies(fleet, machine);
      }

      if (area === "rescan") {
        const blocked = supports(machine, "repositories") ? null : reportsNoRepositories;

        return {
          current: {
            ...machineTarget(machine),
            lastDiscoveryAt: machine.lastDiscoveryAt?.toJSON() ?? null,
            lastStatusAt: machine.lastStatusAt?.toJSON() ?? null,
            blocked,
          },
          revision: machineRevision(machine),
          inputs: inputsFor("Rescan"),
          help:
            blocked ??
            "Give machineId to request a scan. Check lastDiscoveryAt and lastStatusAt here afterwards.",
        };
      }

      if (area === "disks") {
        return {
          current: yield* machines
            .diskReadings(machineId)
            .pipe(
              Effect.flatMap(Schema.encodeEffect(Schema.toCodecJson(Schema.Array(DiskReadings)))),
            ),
        };
      }

      if (Schema.is(ReadingRange)(area)) {
        return {
          current: yield* machines
            .readings({ machineId, range: area })
            .pipe(Effect.flatMap(Schema.encodeEffect(Schema.toCodecJson(MachineReadings)))),
        };
      }

      const reading =
        machine.connection._tag === "Online" && machine.connection.capabilities.reportsLiveUsage
          ? yield* live.watch.pipe(
              Stream.map((frame) =>
                frame.changed.find((value) => value.machineId === machineId && !value.stopped),
              ),
              Stream.filter((value) => value !== undefined),
              Stream.runHead,
              Effect.timeoutOption("5 seconds"),
              Effect.map(Option.flatten),
            )
          : Option.none();

      return Option.isSome(reading)
        ? { current: reading.value }
        : {
            current: null,
            help: "No live reading is available. Check the hour area for the latest stored readings.",
          };
    },
    (effect, caller) => effect.pipe(Effect.tap(() => caller.fleetActions)),
  );

  const planFetch = Effect.fnUntraced(function* (
    fleet: GitFleet,
    action: Extract<FleetAction, { _tag: "Fetch" }>,
    review: Reviewed,
  ) {
    const page = fetchTargets(fleet, action.input.target);
    const { machineId, path } = action.input;

    const selected = page.current.filter(
      (copy) => path === undefined || (copy.machineId === machineId && copy.path === path),
    );

    const blocked = selected.filter((copy) => copy.blocked === unavailable);

    if (
      selected.length &&
      selected.every((copy) => copy.blocked === unavailable || copy.blocked === originConflict)
    ) {
      return yield* blocked.length === selected.length
        ? blockedAction(unavailable)
        : invalid(originConflict);
    }

    const reviewed = yield* review(page);

    const matches = (id: MachineId, folder: string) =>
      matchesReview(reviewed, page.identities, location(id, folder));

    if (!selected.some((copy) => matches(copy.machineId, copy.path))) {
      return yield* new ActionChanged();
    }

    const scope = fetchScope(fleet, action.input, page.current);

    if (!scope) {
      return yield* invalid(
        "Use the target you reviewed. For one checkout give both machineId and path.",
      );
    }

    const request: BatchRequest = { _tag: "Fetch", scope };

    const check = (current: GitFleet) => {
      const { identities } = fetchTargets(current, action.input.target);
      const byMachine = new Map(current.machines.map((machine) => [machine.id, machine]));

      const stillMatches = (id: MachineId, folder: string) => {
        const key = location(id, folder);

        return matches(id, folder) && reviewed.get(key) === identities.get(key);
      };

      if (scope._tag === "Checkout" && !stillMatches(scope.machineId, scope.path)) {
        return () => changed;
      }

      return (id: MachineId, folder: string) => {
        const machine = byMachine.get(id);

        return machine && stillMatches(id, folder) ? actionBlocker(machine, "Fetch") : changed;
      };
    };

    return { request, blocked, check };
  });

  const run = Effect.fn("Client.runFleetAction")(function* (action: FleetAction, revision: string) {
    const caller = yield* CurrentCaller;

    if (caller._tag !== "Grant") {
      return yield* new Denied();
    }

    if (caller.role !== "admin" && adminActions.has(action._tag)) {
      return yield* new Denied();
    }

    const requester = audit.person(caller.owner).pipe(
      Effect.filterOrFail(
        (person) => person !== null,
        () => new Denied(),
      ),
    );

    const record = Effect.fnUntraced(function* (event: SharedEvent) {
      yield* audit.record(event, yield* audit.person(caller.owner), caller.id);
    });

    if (action._tag === "Inspect") {
      return {
        applied: action._tag,
        ...(yield* inspections.run(caller, action.input, revision)),
      };
    }

    if (action._tag === "MeasureDiskUse") {
      return { applied: action._tag, ...(yield* diskUse.run(caller, action.input, revision)) };
    }

    if (action._tag === "UpdateAgent") {
      const review = reviewFor(caller, action._tag, action.input.target, revision);

      return {
        applied: action._tag,
        ...(yield* agentUpdate.run(caller, action.input, review, record)),
      };
    }

    if (action._tag === "ChangeFolder") {
      return {
        applied: action._tag,
        ...(yield* folders.run(caller, action.input, revision, record)),
      };
    }

    if (action._tag === "ForgetCopy") {
      return { applied: action._tag, ...(yield* forgetting.run(caller, action.input, revision)) };
    }

    if (action._tag === "RemoveMachine") {
      return yield* machineRemoval.ask(caller, action.input, revision);
    }

    if (action._tag === "Cancel") {
      const { batchId, runId } = action.input;

      const check = Effect.gen(function* () {
        yield* caller.fleetActions;
        yield* sql`select id from action_batches where id=${batchId} for update`;
        yield* sql`select id from action_runs where batch_id=${batchId} for share`;
        const page = yield* batch(caller, batchId);

        if (!("revision" in page)) {
          return yield* blockedAction(page.help);
        }

        if (page.revision !== revision) {
          return yield* new ActionChanged();
        }

        if (
          runId !== undefined &&
          !page.current.runs.some((candidate) => candidate.id === runId && candidate.canCancel)
        ) {
          return yield* invalid("Choose a cancellable run in this batch.");
        }

        return (runId ? { _tag: "Run", runId } : { _tag: "Batch", batchId }) satisfies CancelTarget;
      });

      yield* check.pipe(
        Effect.andThen(
          audit.recordForOwner({
            owner: caller.owner,
            by: requesterOf(caller),
            event: { _tag: "CancellationRequested", ...action.input },
            detail: {},
          }),
        ),
        sql.withTransaction,
      );

      return yield* check.pipe(
        Effect.flatMap((target) => dispatcher.cancel(target, caller.role)),
        sql.withTransaction,
        Effect.as({
          applied: action._tag,
          batchId,
          help: "Cancellation requested. " + checkBatch,
        }),
      );
    }

    if (action._tag === "Rescan") {
      const { machineId } = action.input;

      const check = Effect.gen(function* () {
        yield* caller.fleetActions;
        yield* sql`select id from machines where id=${machineId} for share`;

        const machine = (yield* feed.current(caller.role, true)).machines.find(
          ({ id }) => id === machineId,
        );

        if (!machine || machineRevision(machine) !== revision) {
          return yield* new ActionChanged();
        }

        if (!supports(machine, "repositories")) {
          return yield* blockedAction(reportsNoRepositories);
        }

        if (machine.connection._tag === "Offline") {
          return yield* blockedAction("Reconnect the machine before requesting a rescan.");
        }

        return { name: machineLabel(machine), since: machine.connection.since };
      });

      const reviewed = yield* sql.withTransaction(
        Effect.gen(function* () {
          const machine = yield* check;
          yield* audit.record(
            { _tag: "RescanRequested", machineId, machineName: machine.name },
            yield* requester,
            caller.id,
          );

          return machine;
        }),
      );

      return yield* Effect.gen(function* () {
        yield* check;

        const sent = yield* sessions.send(
          machineId,
          HubCommand.cases.Refresh.make({}),
          reviewed.since,
        );

        if (sent === null) {
          return yield* new ActionChanged();
        }

        return {
          applied: action._tag,
          help: "Rescan requested. Check lastDiscoveryAt and lastStatusAt in the rescan area.",
        };
      }).pipe(sql.withTransaction);
    }

    return yield* sql.withTransaction(
      Effect.gen(function* () {
        if (isApprovalAction(action._tag)) {
          yield* lockRequests(caller.owner);
        }

        yield* caller.fleetActions;
        const by = yield* requester;
        const fleet = yield* feed.git(caller.role, "plan");

        if (action._tag === "ClearRebuildable") {
          const reviewed = reviewFor(caller, action._tag, action.input.machineId, revision);

          return yield* askForApproval(caller, yield* builds.ask(fleet, action.input, reviewed));
        }

        const target =
          "inspectionId" in action.input ? action.input.inspectionId : action.input.target;

        const review = reviewFor(caller, action._tag, target, revision);

        const plan =
          action._tag === "Fetch"
            ? yield* planFetch(fleet, action, review)
            : isCleanupAction(action)
              ? yield* cleanup.plan(caller, fleet, action, review)
              : yield* planGit(fleet, action, review);

        const { request } = plan;

        if (!mayRun(caller.role, batchTier(request))) {
          return yield* new Denied();
        }

        if ("ask" in plan && plan.ask) {
          const { input, ...ask } = plan.ask;
          const reason = "reason" in action.input ? action.input.reason : undefined;

          return yield* askForApproval(caller, {
            ...ask,
            input: { ...input, ...(reason !== undefined && { reason }) },
          });
        }

        if (action._tag === "Discard") {
          const { machineId, path } = action.input;
          const { title = path, machine, names, facts } = findDiscard(fleet, action.input);

          return yield* askForApproval(caller, {
            action: action._tag,
            target: location(machineId, path),
            name: title,
            ...(machine !== undefined && { machine }),
            input: action.input,
            revision: revisionOf("Discard", facts),
            seen: names,
          });
        }

        const label = yield* audit.clientLabel(caller.owner, caller.id);

        const batchId = yield* dispatcher.start(
          request,
          { ...by, viaClient: true },
          {
            fleet:
              action._tag === "Clone" ? { ...fleet, repositories: cloneSources(fleet) } : fleet,
            label,
            checkRuns: Effect.gen(function* () {
              if (!(yield* Effect.isSuccess(caller.fleetActions))) {
                return () => changed;
              }

              return plan.check(yield* feed.git(caller.role, "dispatch"));
            }),
          },
        );

        return {
          applied: action._tag,
          batchId,
          ...("blocked" in plan && { result: { unavailable: plan.blocked } }),
          help: "help" in plan ? `${plan.help} ${checkBatch}` : checkBatch,
        };
      }),
    );
  }, Effect.uninterruptible);

  return { read, run };
});
