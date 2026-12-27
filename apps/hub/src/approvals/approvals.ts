import { Duration, Effect, Schedule, Schema, Stream } from "effect";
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
import { outliveFailures } from "../persistence/repeatInBackground.ts";
import { findRequest, forgetOldRequests, lockRequests, saveDecision } from "./approvalRequests.ts";
import { findDiscard } from "./reviewDiscard.ts";
import { findLibraryItem, LibraryDeletion } from "./reviewLibraryDeletion.ts";
import { showUnseen, shownClient } from "./untrustedText.ts";

import type { WaitingApproval } from "@fleetfrog/protocol/dashboard/approvals";
import type { BatchId } from "@fleetfrog/protocol/domain/activity";
import type { Role, UserId } from "@fleetfrog/protocol/domain/user";

import type { RequestRow } from "./approvalRequests.ts";

const decodeDiscard = Schema.decodeUnknownEffect(gitInputs.Discard.input);
const decodeDeletion = Schema.decodeUnknownEffect(LibraryDeletion);
const sameApproval = Schema.toEquivalence(Approval);
const missing = Approval.cases.Missing.make({});
const expiryCheck = Duration.seconds(15);
const cleanupInterval = Duration.hours(1);

export const approvals = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const feed = yield* FleetFeed;
  const activity = yield* ActivityStore;
  const activityFeed = yield* ActivityFeed;
  const dispatcher = yield* ActionDispatcher;
  const audit = yield* AuditLog;
  const upkeep = yield* LibraryUpkeep;

  yield* outliveFailures(forgetOldRequests, "Removing old approval requests").pipe(
    Effect.repeat(Schedule.spaced(cleanupInterval)),
    Effect.forkScoped,
  );

  const lockedFleet = Effect.fnUntraced(function* (role: Role) {
    yield* sql`select id from machines order by id for share`;

    return yield* feed.git(role, true);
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
    const found = findDiscard(fleet, yield* decodeDiscard(request.input_json));

    return mayRun(request.role, "cleanup")
      ? found
      : { ...found, problem: "Only an admin can discard changes." };
  });

  const describe = Effect.fnUntraced(function* (
    owner: UserId,
    request: RequestRow | undefined,
    lock?: "forDecision",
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

      const found = yield* review(owner, request, lock);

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
        problem: request.permitted
          ? found.problem
          : `${client ?? "This client"} no longer has access to do this.`,
      });
    }

    if (decision === "Declined") {
      return Approval.cases.Declined.make({ ...asked, decidedAt });
    }

    const approved = { ...asked, decidedAt, revision: request.approved_revision };

    if (batchId === null) {
      return Approval.cases.Finished.make({ ...approved, batchId, outcome: null });
    }

    const { runs } = yield* activity
      .batch(batchId, { role: "admin", userId: owner }, false)
      .pipe(Effect.catchTag("BatchNotFound", Effect.die));

    const state = runs[0]?.run.state;

    return state?._tag === "Finished"
      ? Approval.cases.Finished.make({ ...approved, batchId, outcome: state.outcome })
      : Approval.cases.Running.make({ ...approved, batchId });
  });

  const read = Effect.fnUntraced(function* (owner: UserId, id: string, lock?: "forDecision") {
    return yield* describe(owner, yield* findRequest(owner, id, lock), lock);
  });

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
        const [client] = yield* sql`select 1 from project_grants g join users u on u.id=g.owner
          where g.owner=${owner} and g.id=${request.client} and g.fleet_actions
            and g.project_ids is null and u.role=${request.role} for share of g,u`;

        return client ? plan.check(yield* lockedFleet(request.role)) : () => changed;
      }),
    });
  });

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
    act: (owner: UserId, request: RequestRow) => Effect.Effect<BatchId | null, E, R>,
  ) =>
    Effect.gen(function* () {
      const { owner, write } = yield* requireOwner;
      yield* write;
      yield* lockRequests(owner);
      const request = yield* findRequest(owner, id, "forDecision");
      const current = yield* describe(owner, request, "forDecision");

      if (!request || current._tag !== "Waiting") {
        return current;
      }

      const { name, machine, problem } = current;
      const reviewed = request.permitted ? { ...request, name, machine } : request;

      if (revision === null) {
        yield* saveDecision(owner, reviewed, "Declined", null);
      } else if (problem === null && current.revision === revision) {
        const batchId = yield* act(owner, request);
        yield* saveDecision(owner, reviewed, "Approved", { batchId, revision });
      } else {
        return current;
      }

      return yield* read(owner, id);
    }).pipe(sql.withTransaction, Effect.uninterruptible);

  return {
    approve: Effect.fn("Approvals.approve")(
      ({ id, revision }: { readonly id: string; readonly revision: string }) =>
        decide(
          id,
          revision,
          Effect.fnUntraced(function* (owner, request) {
            return yield* request.action === "Discard"
              ? startDiscard(owner, request)
              : eraseItem(request);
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

      return Stream.mergeAll(
        [
          feed.watch(role).pipe(Stream.as(undefined)),
          activityFeed.changes,
          Stream.tick(expiryCheck),
        ],
        { concurrency: "unbounded" },
      ).pipe(
        Stream.throttle({ cost: () => 1, units: 1, duration: "300 millis", strategy: "shape" }),
        Stream.mapEffect(() => projects.pipe(Effect.andThen(read(owner, id)))),
        Stream.changesWith(sameApproval),
      );
    }),
  };
});
