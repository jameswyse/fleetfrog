import { randomUUID } from "node:crypto";

import {
  Array as Arr,
  DateTime,
  Duration,
  Effect,
  Equal,
  Function,
  Option,
  Predicate,
  Schedule,
  Schema,
  Stream,
  SubscriptionRef,
} from "effect";
import { HttpServerRequest } from "effect/http";
import { SqlClient } from "effect/sql";

import { Approval } from "@fleetfrog/protocol/dashboard/approvals";
import { PersonalSetting } from "@fleetfrog/protocol/dashboard/settingApproval";
import {
  BatchId,
  type CleanupRun,
  type ActionRun,
  type TargetedRun,
} from "@fleetfrog/protocol/domain/activity";
import { CleanupSelection } from "@fleetfrog/protocol/domain/containerCleanup";
import { CacheSelection } from "@fleetfrog/protocol/domain/packageCaches";
import { ServiceSelection } from "@fleetfrog/protocol/domain/serviceUpdate";
import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";
import { mayRun } from "@fleetfrog/protocol/domain/user";

import { ActionDispatcher } from "../actions/actionDispatcher.ts";
import { ActivityFeed } from "../activity/activityFeed.ts";
import { ActivityStore } from "../activity/activityStore.ts";
import { AuditLog } from "../activity/auditLog.ts";
import { manageAgent } from "../agents/manageAgent.ts";
import { archiveEntries } from "../agents/sharedArchives.ts";
import { tailnetIdentity } from "../auth/tailnetIdentity.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { requireOwner } from "../client/clientAuthenticationLive.ts";
import { stillHasFleetAccess } from "../client/clientGrants.ts";
import { changed, gitInputs, planGit } from "../client/gitActions.ts";
import { revisionOf } from "../client/settingActions.ts";
import { purgeSession } from "../history/manageHistory.ts";
import { eraseFromLibrary } from "../library/eraseItems.ts";
import { trash } from "../library/itemEdits.ts";
import { lockLibrary } from "../library/libraryTree.ts";
import { LibraryUpkeep } from "../library/libraryUpkeep.ts";
import { ContainerControls, refused } from "../machines/containerControl.ts";
import { PackageCacheActions } from "../machines/packageCacheActions.ts";
import { removeMachine } from "../machines/removeMachine.ts";
import { outliveFailures } from "../persistence/repeatInBackground.ts";
import { deleteProblemRecord } from "../projects/projectProblems.ts";
import { ProjectStore } from "../projects/projectStore.ts";
import { AutomationStore } from "../settings/automationStore.ts";
import { changeSettings, type RecordChange } from "../settings/changeSettings.ts";
import { reviewSkillsPublish } from "../skills/requestSkillsPublish.ts";
import { decodeT3Sync, describeT3Problems, reviewT3Sync } from "../t3Projects/requestT3Sync.ts";
import { T3ProjectUpdates } from "../t3Projects/t3ProjectUpdates.ts";
import { approvalInspections } from "./approvalInspections.ts";
import {
  canSeeApproval,
  unconfirmedSync,
  findRequest,
  forgetOldRequests,
  lockRequests,
  saveDecision,
} from "./approvalRequests.ts";
import { cleanupReport } from "./cleanupReport.ts";
import { OpenReviews } from "./openReviews.ts";
import { PersonalDeletion } from "./personalDeletions.ts";
import { prepareSetting } from "./prepareSetting.ts";
import { ArchiveDeletion, findArchiveDeletion } from "./reviewArchiveDeletion.ts";
import { AutomaticEmptying, findAutomaticEmptying } from "./reviewAutomaticEmptying.ts";
import { buildClearance } from "./reviewBuildFiles.ts";
import { reviewContainerCleanup } from "./reviewContainerCleanup.ts";
import { findDiscard } from "./reviewDiscard.ts";
import { findFolderRemoval, FolderRemoval, removalCheck } from "./reviewFolderRemoval.ts";
import {
  findLibraryItem,
  findLibraryVersion,
  reviewCommentDeletion,
} from "./reviewLibraryDeletion.ts";
import { findMachineRemoval, MachineRemoval } from "./reviewMachineRemoval.ts";
import { reviewPackageCache } from "./reviewPackageCache.ts";
import { findProject, findRecord } from "./reviewProjectDeletion.ts";
import { reviewServiceUpdate } from "./reviewServiceUpdate.ts";
import { findSession } from "./reviewSessionDeletion.ts";
import { decodeRequestedSetting, rejectSetting, reviewSettings } from "./reviewSettings.ts";
import { findTrash, TrashDeletion } from "./reviewTrash.ts";
import { showUnseen, shownClient } from "./untrustedText.ts";

import type { PairingDetails } from "@fleetfrog/protocol/dashboard/adminSettings";
import type { WaitingApproval } from "@fleetfrog/protocol/dashboard/approvals";
import type { ApprovalInput } from "@fleetfrog/protocol/dashboard/settingApproval";
import type { ActionOutcome, ActionRequest } from "@fleetfrog/protocol/domain/action";
import type { Fleet } from "@fleetfrog/protocol/domain/fleet";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";
import type { UserId } from "@fleetfrog/protocol/domain/user";

import type { RequestRow } from "./approvalRequests.ts";

const decodeDiscard = Schema.decodeUnknownEffect(gitInputs.Discard.input);

const decodeTrashState = Schema.decodeUnknownEffect(
  Schema.Struct({ trashedAt: Schema.optionalKey(Schema.String) }),
);

const decodePersonal = Schema.decodeUnknownEffect(PersonalDeletion);
const decodeRemoval = Schema.decodeUnknownEffect(FolderRemoval);
const decodeArchiveDeletion = Schema.decodeUnknownEffect(ArchiveDeletion);
const decodeTrash = Schema.decodeUnknownEffect(TrashDeletion);
const decodeEmptying = Schema.decodeUnknownEffect(AutomaticEmptying);
const decodeMachineRemoval = Schema.decodeUnknownEffect(MachineRemoval);
const sameApproval = Schema.toEquivalence(Approval);
const missing = Approval.cases.Missing.make({});
const expiryCheck = Duration.seconds(15);
const cleanupInterval = Duration.hours(1);

const stillChecking = "You can approve this once FleetFrog has finished checking.";

const changedNothing: ReadonlyArray<ActionOutcome["_tag"]> = ["Skipped", "MachineOffline"];

function outcomeOf(runs: ReadonlyArray<{ readonly run: ActionRun }>) {
  const outcomes = runs.flatMap(({ run: { state } }) =>
    state._tag === "Finished" ? [state.outcome] : [],
  );

  if (outcomes.length < runs.length) {
    return null;
  }

  const kept = outcomes.filter(({ _tag }) => _tag !== "Succeeded");

  const outcome: ActionOutcome | null =
    kept.find(({ _tag }) => !changedNothing.includes(_tag)) ?? kept[0] ?? outcomes[0] ?? null;

  return { outcome, done: outcomes.length - kept.length, kept: kept.length };
}

export const approvals = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const feed = yield* FleetFeed;
  const activity = yield* ActivityStore;
  const activityFeed = yield* ActivityFeed;
  const dispatcher = yield* ActionDispatcher;
  const audit = yield* AuditLog;
  const upkeep = yield* LibraryUpkeep;
  const inspections = yield* approvalInspections;
  const builds = yield* buildClearance;
  const automation = yield* AutomationStore;
  const settings = yield* changeSettings;
  const settingReview = yield* reviewSettings;
  const prepare = yield* prepareSetting;
  const remove = yield* removeMachine;
  const manage = yield* manageAgent;
  const caches = yield* PackageCacheActions;
  const { cleanup, services } = yield* ContainerControls;
  const t3 = yield* T3ProjectUpdates;

  yield* outliveFailures(forgetOldRequests, "Removing old approval requests").pipe(
    Effect.repeat(Schedule.spaced(cleanupInterval)),
    Effect.forkScoped,
  );

  const findRuns = Effect.fnUntraced(function* (
    fleet: Fleet,
    { id, action, input_json: input }: RequestRow,
  ) {
    if (action === "DeleteArchive") {
      return findArchiveDeletion(
        fleet,
        yield* archiveEntries(sql),
        yield* decodeArchiveDeletion(input),
      );
    }

    return action === "DeleteCopy" || action === "Trash" || action === "RemoveWorktree"
      ? findFolderRemoval(fleet, action, yield* decodeRemoval(input), (scan) =>
          inspections.latest(id, scan),
        )
      : findTrash(fleet, yield* decodeTrash(input));
  });

  const findChange = Effect.fnUntraced(function* (
    fleet: Fleet,
    request: RequestRow,
    lock?: "forDecision",
  ) {
    if (request.action === "ClearRebuildable") {
      return yield* builds.review(fleet, request.id, request.input_json, inspections);
    }

    if (request.action === "RemoveMachine") {
      return findMachineRemoval(fleet, yield* decodeMachineRemoval(request.input_json));
    }

    if (request.action === "EmptyTrashAutomatically") {
      const saved = yield* lock
        ? automation.readForUpdate
        : SubscriptionRef.get(automation.settings);

      const input = yield* decodeEmptying(request.input_json);

      return findAutomaticEmptying(fleet, saved, input, yield* DateTime.now);
    }

    return yield* findRuns(fleet, request);
  });

  const checkFolder = Effect.fnUntraced(function* (
    request: RequestRow | undefined,
    opened: boolean | "confirm",
  ) {
    if (
      !request ||
      request.decided_at !== null ||
      request.expired ||
      !request.permitted ||
      request.role !== "admin" ||
      (request.action !== "DeleteCopy" &&
        request.action !== "Trash" &&
        request.action !== "RemoveWorktree" &&
        request.action !== "ClearRebuildable")
    ) {
      return undefined;
    }

    const fleet = yield* feed.git(request.role);

    if (request.action === "ClearRebuildable") {
      return yield* builds.review(
        fleet,
        request.id,
        request.input_json,
        inspections,
        opened === true,
      );
    }

    const check = removalCheck(fleet, yield* decodeRemoval(request.input_json));

    if (check) {
      yield* inspections.start(request.id, check, opened);
    }

    return undefined;
  });

  const eraseItem = Effect.fnUntraced(function* (target: Parameters<typeof trash>[0]) {
    yield* trash(target);
    yield* eraseFromLibrary(target);
    yield* sql.afterCommit(upkeep.sweepSoon);

    return null;
  });

  const review = Effect.fnUntraced(function* (
    owner: UserId,
    request: RequestRow,
    lock?: "forDecision",
  ) {
    if (request.action === "CleanPackageCache") {
      return yield* reviewPackageCache(request, caches);
    }

    if (request.action === "CleanContainers") {
      return yield* reviewContainerCleanup(request, cleanup);
    }

    if (request.action === "UpdateService") {
      return yield* reviewServiceUpdate(request, services);
    }

    if (request.action === "SyncToT3Code") {
      return yield* reviewT3Sync(request);
    }

    if (request.action === "PublishSkills") {
      return yield* reviewSkillsPublish(owner, request, lock);
    }

    if (request.action === "ChangeSettings") {
      const { change } = yield* decodeRequestedSetting(request.input_json);

      if (!request.permitted || (request.role !== "admin" && !Schema.is(PersonalSetting)(change))) {
        return {
          title: undefined,
          machine: undefined,
          facts: null,
          describe: Function.constNull,
          problem: "Only an admin with settings access can approve this.",
        };
      }

      const found = yield* settingReview.inspect(owner, request.client, change, lock);

      if (change._tag !== "EnableTailscale") {
        return found;
      }

      const http = yield* Effect.serviceOption(HttpServerRequest.HttpServerRequest);

      const login = Option.isSome(http)
        ? yield* tailnetIdentity.pipe(
            Effect.provideService(HttpServerRequest.HttpServerRequest, http.value),
            Effect.map((identity) => identity.login),
            Effect.catchTag("TailscaleRejected", () => Effect.succeed(null)),
          )
        : null;

      return {
        ...found,
        facts: [found.facts, login],
        describe: (seen: ReadonlySet<string>) => ({ ...found.describe(seen), login }),
        problem: found.problem ?? (login ? null : "Open this link through Tailscale Serve."),
      };
    }

    if (request.action === "DeleteLibraryComment") {
      return yield* reviewCommentDeletion(owner, request.input_json, lock);
    }

    if (Object.hasOwn(PersonalDeletion.cases, request.action)) {
      const change = yield* decodePersonal({ _tag: request.action, input: request.input_json });

      switch (change._tag) {
        case "DeleteProject": {
          const { projectId } = change.input;
          const found = yield* findProject(owner, projectId, lock);
          const revision = found.facts?.saved.revision;

          return {
            ...found,
            apply:
              revision !== undefined
                ? ProjectStore.use((store) =>
                    requireOwner.pipe(
                      Effect.flatMap((caller) =>
                        store.approveDeletion(caller, projectId, revision),
                      ),
                    ),
                  )
                : null,
          };
        }

        case "DeleteRecord": {
          const { recordId } = change.input;
          const found = yield* findRecord(owner, recordId, lock);

          return {
            ...found,
            apply: found.facts
              ? deleteProblemRecord({
                  projectId: found.facts.projectId,
                  recordId,
                  updates: found.facts.updates.map(({ updateId, version }) => ({
                    updateId,
                    version,
                  })),
                  merged: found.facts.merged.map(({ id }) => id),
                })
              : null,
          };
        }

        case "DeleteSession": {
          const { session } = change.input;
          const found = yield* findSession(owner, session, lock);

          return {
            ...found,
            apply: found.current
              ? purgeSession(owner, { session, otherCopies: found.current.copies })
              : null,
          };
        }

        case "DeleteLibraryVersion": {
          const { item, version } = change.input;
          const { trashedAt } = yield* decodeTrashState(request.input_json);

          return {
            ...(yield* findLibraryVersion(owner, item, version, trashedAt, lock)),
            apply: eraseItem({ item, version }),
          };
        }

        case "DeleteLibraryItem": {
          const { item } = change.input;

          if (lock) {
            yield* lockLibrary(owner);
          }

          return {
            ...(yield* findLibraryItem(owner, item, yield* decodeTrashState(request.input_json))),
            apply: eraseItem({ item, version: null }),
          };
        }

        default: {
          const exhaustive: never = change;

          return exhaustive;
        }
      }
    }

    const fleet = yield* feed.git(request.role, lock ? "plan" : undefined);

    if (request.action !== "Discard") {
      const found = yield* findChange(fleet, request, lock);

      return request.role === "admin"
        ? found
        : { ...found, checking: false, problem: "Only an admin can approve this." };
    }

    const found = findDiscard(fleet, yield* decodeDiscard(request.input_json));

    return mayRun(request.role, "cleanup")
      ? found
      : { ...found, problem: "Only an admin can discard changes." };
  });

  const describe = Effect.fnUntraced(function* (
    owner: UserId,
    request: RequestRow | undefined,
    reviewed?: Effect.Success<ReturnType<typeof review>>,
  ) {
    if (!request || !canSeeApproval(request.role, request.action)) {
      return missing;
    }

    const client = shownClient(request.label);

    const asked: Pick<WaitingApproval, "action" | "name" | "machine" | "client"> = {
      action: request.action,
      name: showUnseen(request.name),
      machine: request.machine && showUnseen(request.machine),
      client,
    };

    const { decision, decided_at: decidedAt, batch_id: batchId } = request;

    if (decidedAt === null) {
      if (request.expired) {
        return Approval.cases.Expired.make({ ...asked, expiresAt: request.expires_at });
      }

      const found = reviewed ?? (yield* review(owner, request));
      const checking = "checking" in found && found.checking;

      return Approval.cases.Waiting.make({
        ...asked,
        ...(found.title !== undefined && { name: showUnseen(found.title) }),
        ...(found.machine !== undefined && { machine: showUnseen(found.machine) }),
        reason: request.reason,
        requestedAt: request.requested_at,
        expiresAt: request.expires_at,
        revision: revisionOf("approval", [
          request.action,
          request.input_json,
          request.reason,
          request.label,
          request.role,
          found.facts,
        ]),
        findings: found.describe(new Set(request.seen_json)),
        checking: checking && request.permitted,
        problem: request.permitted
          ? checking
            ? stillChecking
            : found.problem
          : `${client ?? "This client"} no longer has access to do this.`,
      });
    }

    if (decision === "Declined") {
      return Approval.cases.Declined.make({ ...asked, decidedAt });
    }

    const approved = { ...asked, decidedAt, revision: request.approved_revision };

    if (batchId === null) {
      if (request.deletion === "Running") {
        return Approval.cases.Running.make({ ...approved, batchId });
      }

      if (request.action === "CleanContainers") {
        const selection = yield* Schema.decodeUnknownEffect(CleanupSelection)(request.input_json);
        const report = cleanupReport(selection, request.cleanup_result);

        return Approval.cases.Finished.make({
          ...approved,
          batchId,
          outcome: report.problem === null ? null : { _tag: "Failed", message: report.problem },
          cleanup: report,
          done: report.deleted.length,
          kept: report.notDeleted.length,
        });
      }

      if (request.action === "UpdateService") {
        const problem =
          request.cleanup_result === null
            ? "FleetFrog couldn't confirm the service update. Check the containers."
            : request.cleanup_result.problem;

        return Approval.cases.Finished.make({
          ...approved,
          batchId,
          outcome: problem ? { _tag: "Failed", message: showUnseen(problem) } : null,
          done: problem ? 0 : 1,
          kept: 0,
        });
      }

      if (request.action === "CleanPackageCache") {
        const result = request.cache_result?.result;
        const cleaned = result?._tag === "Cleaned";

        return Approval.cases.Finished.make({
          ...approved,
          batchId,
          outcome: cleaned
            ? null
            : {
                _tag: "Failed",
                message:
                  result?.message ??
                  "Check the machine before trying again. FleetFrog couldn't confirm the cleanup.",
              },
          ...(request.cache_result && { cache: request.cache_result }),
          done: cleaned ? 1 : 0,
          kept: result?._tag === "Skipped" ? 1 : 0,
        });
      }

      if (request.action === "SyncToT3Code") {
        const problem =
          request.agent_result === null ? unconfirmedSync : request.agent_result || null;

        return Approval.cases.Finished.make({
          ...approved,
          batchId,
          outcome: problem === null ? null : { _tag: "Failed", message: problem },
          done: problem === null ? 1 : 0,
          kept: 0,
        });
      }

      const deletionProblem =
        request.action === "DeleteProject"
          ? "The project is still there."
          : "This request didn’t delete the account. Some projects may have been deleted.";

      const failed = request.deletion === "Failed";

      return Approval.cases.Finished.make({
        ...approved,
        batchId,
        outcome: failed
          ? {
              _tag: "Failed",
              message:
                request.action === "ChangeSettings" && request.target.startsWith("ChangeAgent/")
                  ? (request.agent_result ??
                    "Could not confirm this change. Check the agent settings.")
                  : deletionProblem,
            }
          : null,
        done: failed ? 0 : 1,
        kept: 0,
      });
    }

    const { runs } = yield* activity
      .batch(batchId, { role: "admin", userId: owner }, false)
      .pipe(Effect.catchTag("BatchNotFound", Effect.die));

    const finished = outcomeOf(runs);

    return finished
      ? Approval.cases.Finished.make({ ...approved, batchId, ...finished })
      : Approval.cases.Running.make({ ...approved, batchId });
  });

  const stillGranted = (owner: UserId, request: RequestRow) =>
    stillHasFleetAccess(sql, owner, request.client, request.role);

  const startDiscard = Effect.fnUntraced(function* (owner: UserId, request: RequestRow) {
    const input = yield* decodeDiscard(request.input_json);
    const by = yield* audit.person(owner);
    const fleet = yield* feed.git(request.role, "plan");

    const plan = yield* planGit(fleet, { _tag: "Discard", input }, ({ identities }) =>
      Effect.succeed(identities),
    );

    return yield* dispatcher.start(plan.request, by && { ...by, viaClient: true }, {
      fleet,
      label: request.label,
      checkRuns: Effect.gen(function* () {
        return (yield* stillGranted(owner, request))
          ? plan.check(yield* feed.git(request.role, "dispatch"))
          : () => changed;
      }),
    });
  });

  const startBuilds = Effect.fnUntraced(function* (
    owner: UserId,
    request: RequestRow,
    runs: readonly CleanupRun[],
  ) {
    if (!Arr.isReadonlyArrayNonEmpty(runs)) {
      return yield* Effect.die("No build folders to clear.");
    }

    const by = yield* audit.person(owner);
    const fleet = yield* feed.git(request.role, "plan");

    return yield* dispatcher.start(
      { _tag: "CleanUp", batchId: BatchId.make(randomUUID()), runs },
      by && { ...by, viaClient: true },
      {
        fleet,
        label: request.label,
        checkRuns: Effect.gen(function* () {
          if (!(yield* stillGranted(owner, request))) {
            return () => changed;
          }

          const latest = yield* builds.review(
            yield* feed.git(request.role, "dispatch"),
            request.id,
            request.input_json,
            inspections,
          );

          return latest.checking || latest.problem || !Equal.equals(latest.builds, runs)
            ? () => changed
            : () => null;
        }),
      },
    );
  });

  const startRuns = Effect.fnUntraced(function* (
    owner: UserId,
    request: RequestRow,
    runs: ReadonlyArray<TargetedRun>,
  ) {
    if (!Arr.isReadonlyArrayNonEmpty(runs)) {
      return yield* Effect.die("An approved request had nothing to run.");
    }

    const by = yield* audit.person(owner);
    const fleet = yield* feed.git(request.role, "plan");

    return yield* dispatcher.start({ _tag: "Targeted", runs }, by && { ...by, viaClient: true }, {
      fleet,
      label: request.label,
      checkRuns: Effect.gen(function* () {
        if (!(yield* stillGranted(owner, request))) {
          return () => changed;
        }

        const latest = yield* findRuns(yield* feed.git(request.role, "dispatch"), request);

        return (
          machineId: MachineId,
          _path: string,
          _repositoryKey: string | null,
          action: ActionRequest,
        ) =>
          latest.runs.some(
            (run) => run.machineId === machineId && Equal.equals(run.request, action),
          )
            ? null
            : changed;
      }),
    });
  });

  const recordFor =
    (owner: UserId, { client }: RequestRow): RecordChange<never> =>
    (event) =>
      audit.person(owner).pipe(Effect.flatMap((by) => audit.record(event, by, client)));

  const completeProviderApproval = (owner: UserId, client: string, id: string, revision: string) =>
    Effect.gen(function* () {
      const request = yield* findRequest(owner, id, "forDecision");

      if (!request || request.client !== client || request.decided_at !== null || request.expired) {
        return false;
      }

      const found = yield* review(owner, request, "forDecision");
      const current = yield* describe(owner, request, found);

      if (current._tag !== "Waiting" || current.problem !== null || current.revision !== revision) {
        return false;
      }

      yield* saveDecision(
        owner,
        { ...request, name: current.name, machine: current.machine },
        "Approved",
        { batchId: null, revision },
      );

      return true;
    }).pipe(
      Effect.catchTags({
        Denied: () => Effect.succeed(false),
        StorageUnavailable: () => Effect.succeed(false),
      }),
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.provideService(AuditLog, audit),
    );

  const decide = <E, R>(
    id: string,
    revision: string | null,
    act: (
      owner: UserId,
      request: RequestRow,
      reviewed: Effect.Success<ReturnType<typeof review>>,
    ) => Effect.Effect<BatchId | null | { readonly setup: string }, E, R>,
    writes?: "settings",
    pairing?: PairingDetails,
  ) =>
    Effect.gen(function* () {
      const { owner, write } = yield* requireOwner;

      const answer = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* lockRequests(owner);

            if (writes === "settings") {
              yield* sql`lock table settings in share row exclusive mode`;
            }

            yield* write;
            const request = yield* findRequest(owner, id, "forDecision");

            if (!request || request.decided_at !== null || request.expired) {
              return yield* describe(owner, request);
            }

            const found = yield* review(owner, request, "forDecision");
            const current = yield* describe(owner, request, found);

            if (current._tag !== "Waiting") {
              return current;
            }

            const { name, machine, problem } = current;
            const reviewed = request.permitted ? { ...request, name, machine } : request;

            if (revision === null) {
              yield* saveDecision(owner, reviewed, "Declined", null);
            } else if (problem === null && current.revision === revision) {
              const batchId = yield* act(owner, request, found);

              if (Predicate.isObject(batchId)) {
                return { ...current, providerSetup: batchId.setup };
              }

              yield* saveDecision(owner, reviewed, "Approved", { batchId, revision });

              if (request.action === "UpdateService") {
                return {
                  _tag: "ApprovedService" as const,
                  selection: yield* Schema.decodeUnknownEffect(ServiceSelection)(
                    request.input_json,
                  ),
                  client: request.client,
                };
              }

              if (request.action === "CleanPackageCache") {
                return {
                  _tag: "ApprovedCache" as const,
                  selection: yield* Schema.decodeUnknownEffect(CacheSelection)(request.input_json),
                  client: request.client,
                };
              }

              if (request.action === "SyncToT3Code") {
                return {
                  _tag: "ApprovedT3Sync" as const,
                  ...(yield* decodeT3Sync(request.input_json)),
                  client: request.client,
                };
              }

              if (request.action === "CleanContainers") {
                return {
                  _tag: "ApprovedCleanup" as const,
                  selection: yield* Schema.decodeUnknownEffect(CleanupSelection)(
                    request.input_json,
                  ),
                  client: request.client,
                };
              }

              if (current.findings?._tag === "ChangeSettings") {
                const { change } = current.findings;

                if (change._tag === "ChangeAgent") {
                  return {
                    _tag: "ApprovedAgent" as const,
                    input: change.input,
                    client: request.client,
                  };
                }

                if (
                  pairing ||
                  change._tag === "CreateToken" ||
                  (change._tag === "RevokeClient" && change.input.clientId === request.client)
                ) {
                  return Approval.cases.Finished.make({
                    name,
                    machine,
                    client: current.client,
                    action: current.action,
                    revision,
                    decidedAt: yield* DateTime.now,
                    batchId: null,
                    outcome: null,
                    done: 1,
                    kept: 0,
                    ...(pairing && { pairing }),
                    ...(change._tag === "CreateToken" && { tokenCreated: true as const }),
                  });
                }
              }
            } else {
              return current;
            }

            return null;
          }),
        )
        .pipe(Effect.scoped);

      if (answer?._tag === "ApprovedAgent") {
        const approved = yield* findRequest(owner, id);

        const result =
          approved?.permitted && approved.role === "admin"
            ? yield* manage(answer.input, owner, answer.client)
            : { problem: "The client no longer has permission to change this agent." };

        yield* sql`update approval_requests set agent_result=${result.problem ?? ""} where id=${id} and owner=${owner}`;
      } else if (answer?._tag === "ApprovedCache") {
        const approved = yield* findRequest(owner, id);

        const result = approved?.permitted
          ? yield* caches.run(answer.selection, owner, answer.client)
          : {
              _tag: "Skipped" as const,
              message: "The client no longer has access to package caches.",
            };

        const report = { beforeBytes: answer.selection.cache.bytes, result };
        yield* sql`update approval_requests set cache_result=${JSON.stringify(report)} where id=${id} and owner=${owner}`;
      } else if (answer?._tag === "ApprovedT3Sync") {
        const approved = yield* findRequest(owner, id);

        const problem =
          approved?.permitted && approved.role === "admin"
            ? yield* t3.update({ owner, by: { grant: answer.client } }, answer.changes).pipe(
                Stream.runCollect,
                Effect.map((results) => describeT3Problems(results, answer.machines)),
                Effect.orElseSucceed(() => unconfirmedSync),
              )
            : "The client no longer has permission to sync projects.";

        yield* sql`update approval_requests set agent_result=${problem ?? ""} where id=${id} and owner=${owner}`;
      } else if (answer?._tag === "ApprovedCleanup" || answer?._tag === "ApprovedService") {
        const approved = yield* findRequest(owner, id);

        const result = approved?.permitted
          ? answer._tag === "ApprovedService"
            ? yield* services.run(answer.selection, owner, answer.client)
            : yield* cleanup.run(answer.selection, owner, answer.client)
          : refused("The client no longer has permission to change these containers.");

        yield* sql`update approval_requests set cleanup_result=${JSON.stringify(result)} where id=${id} and owner=${owner}`;
      } else if (answer) {
        return answer;
      }

      return yield* describe(owner, yield* findRequest(owner, id));
    }).pipe(Effect.uninterruptible);

  return {
    approve: Effect.fn("Approvals.approve")(
      function* (input: ApprovalInput) {
        const { id, revision } = input;
        const caller = yield* requireOwner;
        const pending = yield* findRequest(caller.owner, id);

        if (pending?.action === "Trash" || pending?.action === "DeleteCopy") {
          yield* caller.write;
          yield* checkFolder(pending, "confirm");
        }

        const prepareChange = Effect.gen(function* () {
          if (pending?.action !== "ChangeSettings") {
            return null;
          }

          yield* caller.write;
          const current = yield* describe(caller.owner, pending);

          if (
            current._tag !== "Waiting" ||
            current.revision !== revision ||
            current.problem !== null ||
            current.findings?._tag !== "ChangeSettings"
          ) {
            return null;
          }

          return yield* prepare(caller, current.findings, input, recordFor(caller.owner, pending), {
            client: pending.client,
            complete: completeProviderApproval(caller.owner, pending.client, id, revision),
          });
        });

        const prepared = yield* prepareChange;

        return yield* decide(
          id,
          revision,
          Effect.fnUntraced(function* (owner, request, found) {
            switch (request.action) {
              case "UpdateService":
              case "CleanPackageCache":
              case "CleanContainers":
              case "SyncToT3Code":
                return null;

              case "ChangeSettings": {
                if (!prepared) {
                  return yield* rejectSetting("Review the current settings and try again.");
                }

                const result = yield* prepared.save;

                return Predicate.isObject(result) && "setup" in result && result.setup
                  ? { setup: result.setup }
                  : null;
              }

              case "DeleteLibraryComment":
              case "DeleteLibraryItem":
              case "DeleteLibraryVersion":
              case "DeleteProject":
              case "DeleteRecord":
              case "DeleteSession":
                if (!("apply" in found) || !found.apply) {
                  return yield* Effect.die("No deletion for an approved request");
                }

                yield* found.apply;

                return null;
              case "PublishSkills":
                if (!("publish" in found)) {
                  return yield* Effect.die("No skills to publish for an approved request");
                }

                yield* found.publish(input.leaveOut ?? []);

                return null;
              case "Discard":
                return yield* startDiscard(owner, request);
              case "EmptyTrashAutomatically":
                yield* settings(recordFor(owner, request)).UpdateAutomation(
                  yield* decodeEmptying(request.input_json),
                );

                return null;

              case "RemoveMachine": {
                const { machineId } = yield* decodeMachineRemoval(request.input_json);
                yield* remove(machineId, recordFor(owner, request));

                return null;
              }

              case "ClearRebuildable":
                return yield* startBuilds(owner, request, "builds" in found ? found.builds : []);
              case "Trash":
              case "DeleteCopy":
              case "RemoveWorktree":
              case "DeleteArchive":
              case "EmptyTrash":
                return yield* startRuns(owner, request, "runs" in found ? found.runs : []);

              default: {
                const exhaustive: never = request.action;

                return exhaustive;
              }
            }
          }),
          prepared ? "settings" : undefined,
          prepared && "pairing" in prepared ? prepared.pairing : undefined,
        );
      },
      Effect.catchTags({
        UserNotFound: () => Effect.fail(rejectSetting("This account is no longer available.")),
        LastAdmin: () => Effect.fail(rejectSetting("Keep at least one admin.")),
        CannotChangeOwnRole: () => Effect.fail(rejectSetting("You can't change your own role.")),
        RoleManagedByGroup: () => Effect.fail(rejectSetting("The provider manages this role.")),
        EmailTaken: () => Effect.fail(rejectSetting("A user already has this email address.")),
        OnlyWayToSignIn: ({ message }) => Effect.fail(rejectSetting(message)),
        ProviderRejected: () =>
          Effect.fail(rejectSetting("Check the OpenID Connect settings and try again.")),
        TailscaleServeUnavailable: ({ message }) => Effect.fail(rejectSetting(message)),
        WrongPassword: () => Effect.fail(rejectSetting("Check your current password.")),
        TooManyAttempts: ({ retryAfterSeconds }) =>
          Effect.fail(rejectSetting(`Try again in ${retryAfterSeconds} seconds.`)),
        BackupKeyLost: () =>
          Effect.fail(rejectSetting("The hub can't find the matching backup key.")),
        GithubRejected: ({ message }) => Effect.fail(rejectSetting(message)),
        SandboxKeyRejected: ({ message }) => Effect.fail(rejectSetting(message)),
        TailscaleRejected: ({ message }) => Effect.fail(rejectSetting(message)),
        BucketRejected: ({ message }) => Effect.fail(rejectSetting(message)),
        Conflict: () =>
          Effect.fail(rejectSetting("This changed. Ask the client for a new request.")),
        InvalidSelection: () =>
          Effect.fail(rejectSetting("Choose available projects and ask for a new request.")),
        ProjectsUnavailable: () => Effect.fail(new StorageUnavailable()),
        ActionChanged: Effect.die,
        InvalidAction: Effect.die,
        LibraryItemMissing: Effect.die,
        LibraryOnlyVersion: Effect.die,
        LibraryVersionMissing: Effect.die,
        MachineNotFound: Effect.die,
        FeatureUnsupported: Effect.die,
        FeatureOffOnMachine: Effect.die,
        NoCloneSource: Effect.die,
        NothingToRun: Effect.die,
        RepositoryNotFound: Effect.die,
      }),
    ),
    decline: Effect.fn("Approvals.decline")(({ id }: { readonly id: string }) =>
      decide(id, null, () => Effect.succeed(null)),
    ),
    watch: Effect.fnUntraced(function* (id: string) {
      const { owner, role, projects } = yield* requireOwner;
      yield* OpenReviews.use((reviews) => reviews.watch(owner, id));

      yield* checkFolder(yield* findRequest(owner, id), true);

      return Stream.mergeAll(
        [
          feed.watch(role).pipe(Stream.as(undefined)),
          activityFeed.changes,
          inspections.finished,
          Stream.tick(expiryCheck),
        ],
        { concurrency: "unbounded" },
      ).pipe(
        Stream.throttle({ cost: () => 1, units: 1, duration: "300 millis", strategy: "shape" }),
        Stream.mapEffect(
          Effect.fnUntraced(function* () {
            yield* projects;
            const request = yield* findRequest(owner, id);
            const checked = yield* checkFolder(request, false);

            return yield* describe(owner, request, checked);
          }),
        ),
        Stream.changesWith(sameApproval),
      );
    }),
  };
});
