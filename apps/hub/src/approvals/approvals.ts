import {
  Array as Arr,
  DateTime,
  Duration,
  Effect,
  Equal,
  Schedule,
  Schema,
  Stream,
  SubscriptionRef,
} from "effect";
import { SqlClient } from "effect/sql";

import { Approval } from "@fleetfrog/protocol/dashboard/approvals";
import { mayRun } from "@fleetfrog/protocol/domain/user";

import { ActionDispatcher } from "../actions/actionDispatcher.ts";
import { ActivityFeed } from "../activity/activityFeed.ts";
import { ActivityStore } from "../activity/activityStore.ts";
import { AuditLog } from "../activity/auditLog.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { requireOwner } from "../client/clientAuthenticationLive.ts";
import { changed, gitInputs, planGit } from "../client/gitActions.ts";
import { revisionOf } from "../client/settingActions.ts";
import { LibraryUpkeep } from "../library/libraryUpkeep.ts";
import { erase, trash } from "../library/manageLibrary.ts";
import { removeMachine } from "../machines/removeMachine.ts";
import { outliveFailures } from "../persistence/repeatInBackground.ts";
import { AutomationStore } from "../settings/automationStore.ts";
import { changeSettings, type RecordChange } from "../settings/changeSettings.ts";
import { approvalInspections } from "./approvalInspections.ts";
import { findRequest, forgetOldRequests, lockRequests, saveDecision } from "./approvalRequests.ts";
import { AutomaticEmptying, findAutomaticEmptying } from "./reviewAutomaticEmptying.ts";
import { findDiscard } from "./reviewDiscard.ts";
import { findFolderRemoval, FolderRemoval, removalCheck } from "./reviewFolderRemoval.ts";
import { findLibraryItem, LibraryDeletion } from "./reviewLibraryDeletion.ts";
import { findMachineRemoval, MachineRemoval } from "./reviewMachineRemoval.ts";
import { findTrash, TrashDeletion } from "./reviewTrash.ts";
import { showUnseen, shownClient } from "./untrustedText.ts";

import type { WaitingApproval } from "@fleetfrog/protocol/dashboard/approvals";
import type { ActionOutcome, ActionRequest } from "@fleetfrog/protocol/domain/action";
import type { ActionRun, BatchId, TargetedRun } from "@fleetfrog/protocol/domain/activity";
import type { Fleet } from "@fleetfrog/protocol/domain/fleet";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";
import type { Role, UserId } from "@fleetfrog/protocol/domain/user";

import type { RequestRow } from "./approvalRequests.ts";

const decodeDiscard = Schema.decodeUnknownEffect(gitInputs.Discard.input);
const decodeDeletion = Schema.decodeUnknownEffect(LibraryDeletion);
const decodeRemoval = Schema.decodeUnknownEffect(FolderRemoval);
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
  const automation = yield* AutomationStore;
  const settings = yield* changeSettings;
  const remove = yield* removeMachine;

  yield* outliveFailures(forgetOldRequests, "Removing old approval requests").pipe(
    Effect.repeat(Schedule.spaced(cleanupInterval)),
    Effect.forkScoped,
  );

  const lockedFleet = Effect.fnUntraced(function* (role: Role) {
    yield* sql`select id from machines order by id for share`;

    return yield* feed.git(role, true);
  });

  const findRuns = Effect.fnUntraced(function* (
    fleet: Fleet,
    { id, action, input_json: input }: RequestRow,
  ) {
    return action === "DeleteCopy" || action === "RemoveWorktree"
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
    opened: boolean,
  ) {
    if (
      !request ||
      request.decided_at !== null ||
      request.expired ||
      !request.permitted ||
      request.role !== "admin" ||
      (request.action !== "DeleteCopy" && request.action !== "RemoveWorktree")
    ) {
      return;
    }

    const fleet = yield* feed.git(request.role);
    const check = removalCheck(fleet, yield* decodeRemoval(request.input_json));

    if (check) {
      yield* inspections.start(request.id, check, opened);
    }
  });

  const review = Effect.fnUntraced(function* (
    owner: UserId,
    request: RequestRow,
    lock?: "forDecision",
  ) {
    if (request.action === "DeleteLibraryItem") {
      const { item } = yield* decodeDeletion(request.input_json);

      if (lock) {
        yield* sql`select 1 from library_items where owner=${owner} and id=${item} for update`;
      }

      return yield* findLibraryItem(owner, item);
    }

    const fleet = yield* lock ? lockedFleet(request.role) : feed.git(request.role);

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
    if (!request) {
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
      return Approval.cases.Finished.make({
        ...approved,
        batchId,
        outcome: null,
        done: 1,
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
    sql`select 1 from project_grants g join users u on u.id=g.owner
      where g.owner=${owner} and g.id=${request.client} and g.fleet_actions
        and g.project_ids is null and u.role=${request.role} for share of g,u`.pipe(
      Effect.map((clients) => clients.length > 0),
    );

  const startDiscard = Effect.fnUntraced(function* (owner: UserId, request: RequestRow) {
    const input = yield* decodeDiscard(request.input_json);
    const by = yield* audit.person(owner);
    const fleet = yield* lockedFleet(request.role);

    const plan = yield* planGit(fleet, { _tag: "Discard", input }, ({ identities }) =>
      Effect.succeed(identities),
    );

    return yield* dispatcher.start(plan.request, by && { ...by, viaClient: true }, {
      fleet,
      label: request.label,
      checkRuns: Effect.gen(function* () {
        return (yield* stillGranted(owner, request))
          ? plan.check(yield* lockedFleet(request.role))
          : () => changed;
      }),
    });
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
    const fleet = yield* lockedFleet(request.role);

    return yield* dispatcher.start({ _tag: "Targeted", runs }, by && { ...by, viaClient: true }, {
      fleet,
      label: request.label,
      checkRuns: Effect.gen(function* () {
        if (!(yield* stillGranted(owner, request))) {
          return () => changed;
        }

        const latest = yield* findRuns(yield* lockedFleet(request.role), request);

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

  const eraseItem = Effect.fnUntraced(function* (request: RequestRow) {
    const { item } = yield* decodeDeletion(request.input_json);
    yield* trash({ item, version: null });
    yield* erase({ item, version: null });
    yield* sql.afterCommit(upkeep.sweepSoon);

    return null;
  });

  const decide = <E, R>(
    id: string,
    revision: string | null,
    act: (
      owner: UserId,
      request: RequestRow,
      reviewed: Effect.Success<ReturnType<typeof review>>,
    ) => Effect.Effect<BatchId | null, E, R>,
  ) =>
    Effect.gen(function* () {
      const { owner, write } = yield* requireOwner;
      yield* write;
      yield* lockRequests(owner);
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
        yield* saveDecision(owner, reviewed, "Approved", { batchId, revision });
      } else {
        return current;
      }

      return yield* describe(owner, yield* findRequest(owner, id));
    }).pipe(sql.withTransaction, Effect.uninterruptible);

  return {
    approve: Effect.fn("Approvals.approve")(
      ({ id, revision }: { readonly id: string; readonly revision: string }) =>
        decide(
          id,
          revision,
          Effect.fnUntraced(function* (owner, request, found) {
            switch (request.action) {
              case "DeleteLibraryItem":
                return yield* eraseItem(request);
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

              case "DeleteCopy":
              case "RemoveWorktree":
              case "EmptyTrash":
                return yield* startRuns(owner, request, "runs" in found ? found.runs : []);

              default: {
                const exhaustive: never = request.action;

                return exhaustive;
              }
            }
          }),
        ).pipe(
          Effect.catchTags({
            ActionChanged: Effect.die,
            InvalidAction: Effect.die,
            LibraryItemMissing: Effect.die,
            LibraryOnlyVersion: Effect.die,
            LibraryVersionMissing: Effect.die,
            MachineNotFound: Effect.die,
            NoCloneSource: Effect.die,
            NothingToRun: Effect.die,
            RepositoryNotFound: Effect.die,
          }),
        ),
    ),
    decline: Effect.fn("Approvals.decline")(({ id }: { readonly id: string }) =>
      decide(id, null, () => Effect.succeed(null)),
    ),
    watch: Effect.fnUntraced(function* (id: string) {
      const { owner, role, projects } = yield* requireOwner;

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
            yield* checkFolder(request, false);

            return yield* describe(owner, request);
          }),
        ),
        Stream.changesWith(sameApproval),
      );
    }),
  };
});
