import { Array as Arr, Effect, Predicate, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { AskingReason } from "@fleetfrog/protocol/dashboard/approvals";
import { ActionChanged, InvalidAction } from "@fleetfrog/protocol/dashboard/clientActions";
import { CurrentCaller, Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { T3SyncReview } from "@fleetfrog/protocol/dashboard/t3ProjectUpdate";
import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";

import { askForApproval, lockRequests } from "../approvals/approvalRequests.ts";
import { showUnseen } from "../approvals/untrustedText.ts";
import { revisionOf } from "../client/settingActions.ts";
import { T3ProjectUpdates } from "./t3ProjectUpdates.ts";

import type { ApprovalFindings } from "@fleetfrog/protocol/dashboard/approvals";
import type {
  ChosenT3Changes,
  PlannedT3Change,
  PlannedT3Project,
  T3MachineResult,
  T3ProjectsPlan,
} from "@fleetfrog/protocol/dashboard/t3ProjectUpdate";

import type { RequestRow } from "../approvals/approvalRequests.ts";

type MachineChanges = PlannedT3Project["machines"][number];

const Input = Schema.Struct({
  keys: Schema.optionalKey(Schema.NonEmptyArray(Schema.String)),
  reason: Schema.optionalKey(AskingReason),
});

export const T3SyncAction = Schema.TaggedUnion({ SyncToT3Code: { input: Input } });

const { schema: inputSchema, definitions } = Schema.toJsonSchemaDocument(Input);

const requireFleetAdmin = Effect.gen(function* () {
  const caller = yield* CurrentCaller;

  if (caller._tag !== "Grant" || caller.role !== "admin") {
    return yield* new Denied();
  }

  yield* caller.fleetActions;

  return caller;
});

const read = Effect.gen(function* () {
  const caller = yield* requireFleetAdmin;

  const plan = yield* T3ProjectUpdates.use((updates) => updates.plan(caller.owner)).pipe(
    Effect.catchTag("ProjectsUnavailable", () => Effect.fail(new StorageUnavailable())),
  );

  const revision = revisionOf("SyncToT3Code", {
    ...plan,
    projects: plan.projects.map((project) => ({
      ...project,
      machines: project.machines.map((machine) => ({
        ...machine,
        changes: machine.changes.map((change) =>
          change._tag === "Archive" ? { key: change.key, chosen: change.chosen } : change,
        ),
      })),
    })),
  });

  return { caller, plan, revision };
});

export const readT3Sync = Effect.map(read, ({ plan, revision }) => ({
  current: {
    projects: plan.projects.map(({ projectId, name, machines }) => ({ projectId, name, machines })),
    machines: plan.machines,
  },
  revision,
  inputs: {
    SyncToT3Code: {
      ...inputSchema,
      additionalProperties: false,
      ...(Object.keys(definitions).length > 0 && { $defs: definitions }),
    },
  },
  help: "These changes would make T3 Code's projects match FleetFrog's. Leave out keys to ask for every change marked chosen, or list the keys to include. Include a project's Add or Update with its Archive changes. Archived projects keep their threads and settings. Give your person the link to approve the request.",
}));

const isProjectChange = ({ _tag }: PlannedT3Change) => _tag === "Add" || _tag === "Update";

function selectFrom({ machineId, changes }: MachineChanges, wanted: ReadonlySet<string> | null) {
  const picked = changes.filter(
    (change) => change._tag !== "FolderTaken" && (wanted?.has(change.key) ?? change.chosen),
  );

  return changes.some(isProjectChange) && !picked.some(isProjectChange)
    ? []
    : [{ machineId, changes: picked }];
}

function selectChanges(plan: T3ProjectsPlan, wanted: ReadonlySet<string> | null) {
  const projects = plan.projects.flatMap((project) => {
    const machines = project.machines
      .flatMap((machine) => selectFrom(machine, wanted))
      .filter(({ changes }) => changes.length > 0);

    return machines.length > 0 ? { ...project, machines } : [];
  });

  const changes = plan.machines.flatMap(({ machineId }): ChosenT3Changes | readonly [] => {
    const keys = projects.flatMap(({ machines }) =>
      machines.flatMap((machine) =>
        machine.machineId === machineId
          ? machine.changes.flatMap((change) => ("key" in change ? change.key : []))
          : [],
      ),
    );

    return Arr.isArrayNonEmpty(keys) ? { machineId, keys } : [];
  });

  const machines = plan.machines.flatMap(({ machineId, label }) =>
    changes.some((each) => each.machineId === machineId) ? { machineId, label } : [],
  );

  return { projects, machines, changes };
}

export const askForT3Sync = Effect.fn("Approvals.requestT3Sync")(function* (
  { input }: typeof T3SyncAction.Type,
  revision: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const { caller, plan, revision: latest } = yield* read;

  if (latest !== revision) {
    return yield* new ActionChanged();
  }

  const wanted = input.keys ? new Set(input.keys) : null;
  const { projects, machines, changes } = selectChanges(plan, wanted);
  const [first, ...others] = projects;

  if (!first || !Arr.isArrayNonEmpty(changes)) {
    return yield* new InvalidAction({
      reason: wanted
        ? "Choose keys from the sync-to-t3-code area."
        : "No change is marked chosen. List the keys to include.",
    });
  }

  if (wanted && !wanted.isSubsetOf(new Set(changes.flatMap(({ keys }) => keys)))) {
    return yield* new InvalidAction({
      reason: "Use the listed keys and include a project's Add or Update with its Archive changes.",
    });
  }

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* lockRequests(caller.owner);
      yield* requireFleetAdmin;

      return yield* askForApproval(caller, {
        action: "SyncToT3Code",
        target: "projects",
        name: others.length > 0 ? `${projects.length} projects` : `“${first.name}”`,
        input: {
          projects,
          machines,
          changes,
          ...(input.reason !== undefined && { reason: input.reason }),
        },
        revision,
        seen: [],
      });
    }),
  );
});

export const decodeT3Sync = Schema.decodeUnknownEffect(T3SyncReview);

const decodeForReview = (stored: unknown) =>
  decodeT3Sync(
    JSON.parse(JSON.stringify(stored), (_key, value: unknown) =>
      Predicate.isString(value) ? showUnseen(value) : value,
    ),
  );

export const reviewT3Sync = Effect.fnUntraced(function* (request: RequestRow) {
  const { projects, machines, changes } = yield* decodeForReview(request.input_json);

  return {
    title: undefined,
    machine: undefined,
    facts: changes,
    problem: null,
    describe: (): ApprovalFindings | null =>
      request.permitted ? { _tag: "SyncToT3Code", projects, machines, changes } : null,
  };
});

type NotMade = Extract<T3MachineResult["result"], { _tag: "Updated" }>["notMade"];

function describeNotMade(notMade: NotMade) {
  const paths = notMade.flatMap(({ reason }) =>
    reason._tag === "FolderUnavailable" ? showUnseen(reason.path) : [],
  );

  const outdated = notMade.filter(({ reason }) => reason._tag === "ProjectChanged").length;
  const needsUpdate = notMade.filter(({ reason }) => reason._tag === "Unfinished").length;

  const unconfirmed = notMade.length - paths.length - outdated - needsUpdate;
  const [first, ...others] = new Set(paths);
  const more = others.length === 1 ? "1 other folder" : `${others.length} other folders`;
  const folders = others.length > 0 ? `${first} and ${more}` : first;

  const skipped = (count: number) =>
    count === 1 ? "1 change wasn't made" : `${count} changes weren't made`;

  const sentences = [
    paths.length > 0 && `${skipped(paths.length)}, because the agent couldn't open ${folders}`,
    outdated > 0 && `${skipped(outdated)}, because the projects changed in the meantime`,
    needsUpdate > 0 &&
      `${skipped(needsUpdate)}. Update the FleetFrog agent to archive projects with unfinished threads`,
    unconfirmed > 0 &&
      `FleetFrog couldn't confirm ${unconfirmed === 1 ? "1 change" : `${unconfirmed} changes`}`,
  ].filter((sentence) => sentence !== false);

  return sentences.length > 0 ? sentences.join(". ") : null;
}

function describeProblem({ result }: T3MachineResult) {
  switch (result._tag) {
    case "PlanChanged":
      return "nothing was synced, because its changes are different now";
    case "Unavailable":
      return result.problem === "NoAnswer"
        ? "FleetFrog couldn't confirm the changes"
        : "nothing was synced, because T3 Code wasn't available";
    case "Updated":
      return describeNotMade(result.notMade);

    default: {
      const exhaustive: never = result;

      return exhaustive;
    }
  }
}

export function describeT3Problems(
  results: readonly T3MachineResult[],
  machines: T3SyncReview["machines"],
) {
  const lines = machines.flatMap(({ machineId, label }) => {
    const found = results.find((each) => each.machineId === machineId);
    const problem = found ? describeProblem(found) : "FleetFrog couldn't confirm the changes";

    return problem ? `${showUnseen(label)}: ${problem}.` : [];
  });

  return lines.length > 0 ? lines.join("\n") : null;
}
