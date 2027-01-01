import { randomUUID } from "node:crypto";
import { dirname } from "node:path/posix";

import { Array as Arr, type Cause, Context, Effect, Layer, Queue, Schema, Stream } from "effect";
import { SqlClient } from "effect/sql";

import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { T3ProjectsReply, T3ProjectsRequest } from "@fleetfrog/protocol/domain/t3Projects";

import { AuditLog, type Requester } from "../activity/auditLog.ts";
import { T3ProjectRequests } from "../agents/t3ProjectRequests.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { readDirectory } from "../projects/projectDirectory.ts";
import { ProjectStore } from "../projects/projectStore.ts";
import { planT3Projects } from "./planT3Projects.ts";

import type { ProjectsUnavailable } from "@fleetfrog/protocol/dashboard/clientRpcs";
import type {
  ChosenT3Changes,
  T3ChangeNotMade,
  T3MachineProblem,
  T3MachineResult,
  T3ProjectsPlan,
} from "@fleetfrog/protocol/dashboard/t3ProjectUpdate";
import type { Fleet, Machine } from "@fleetfrog/protocol/domain/fleet";
import type {
  T3ChangeResult,
  T3ProjectChange,
  T3Unavailable,
} from "@fleetfrog/protocol/domain/t3Projects";
import type { UserId } from "@fleetfrog/protocol/domain/user";

import type { StorageError } from "../persistence/storageFailure.ts";
import type { MachineWithT3, ProjectForT3 } from "./matchT3Projects.ts";
import type { PlannedUpdate } from "./planT3Projects.ts";

type Failure = StorageError | ProjectsUnavailable;

interface Caller {
  readonly owner: UserId;
  readonly by: Requester;
}

interface ChosenUpdate {
  readonly update: PlannedUpdate;
  readonly combines: boolean;
  readonly leftovers: PlannedUpdate["leftovers"];
  readonly change: T3ProjectChange;
}

const decodeMainRepositories = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ project_id: Schema.String, repository_key: Schema.String })),
);

const absoluteFolder = (path: string) => (path.startsWith("/") ? path.replace(/\/+$/u, "") : "");

const readProjects = Effect.fnUntraced(function* (owner: UserId) {
  const sql = yield* SqlClient.SqlClient;
  const saved = yield* ProjectStore.use((store) => store.list(owner));
  const directory = yield* readDirectory(owner);

  const main = new Map(
    (yield* sql`select project_id,repository_key from t3_main_repositories where owner=${owner}`.pipe(
      Effect.flatMap(decodeMainRepositories),
    )).map((row) => [row.project_id, row.repository_key]),
  );

  const colors = new Map(directory?.groups.map(({ id, color }) => [id, color]));
  const appearances = new Map(directory?.appearances.map((each) => [each.projectId, each]));

  return saved
    .map(({ projectId, name, links, references }): ProjectForT3 => {
      const appearance = appearances.get(projectId);

      return {
        projectId,
        name,
        icon: appearance?.icon ?? null,
        color: colors.get(appearance?.groupId ?? "") ?? null,
        repositories: links.map(({ key }) => key),
        folders: references.flatMap(({ target }) => {
          const path = target._tag === "Folder" ? absoluteFolder(target.path) : "";

          return target._tag === "Folder" && path ? [{ machineId: target.machineId, path }] : [];
        }),
        mainRepository: main.get(projectId) ?? null,
      };
    })
    .toSorted((a, b) => a.name.localeCompare(b.name));
});

function clonesOn(machine: Machine, { repositories }: Fleet) {
  return repositories.flatMap(({ key, label, checkouts }) =>
    checkouts.flatMap(({ machineId, checkout }) =>
      machineId === machine.id &&
      checkout.worktree._tag === "Main" &&
      checkout.placement._tag === "Repositories" &&
      !checkout.unavailable
        ? { key, label, path: checkout.path }
        : [],
    ),
  );
}

function foldersToRead(
  machine: Machine,
  clones: MachineWithT3["clones"],
  projects: readonly ProjectForT3[],
) {
  const linked = new Set(projects.flatMap(({ repositories }) => repositories));
  const paths = clones.flatMap(({ key, path }) => (linked.has(key) ? path : []));

  return Arr.dedupe([
    ...paths,
    ...projects.flatMap(({ folders }) =>
      folders.flatMap(({ machineId, path }) => (machineId === machine.id ? path : [])),
    ),
    ...paths.map(dirname),
  ]);
}

function problemBeforeAsking({ connection, allowsT3Projects }: Machine): T3MachineProblem | null {
  if (connection._tag === "Offline") {
    return "Offline";
  }

  if (allowsT3Projects === undefined) {
    return "OldAgent";
  }

  return allowsT3Projects ? null : "NotAllowed";
}

function describeIcon({ update }: ChosenUpdate) {
  const { previousIcon } = update;

  if (previousIcon === null) {
    return null;
  }

  switch (previousIcon._tag) {
    case "Lucide":
      return `${previousIcon.name} (${previousIcon.color})`;
    case "Picture":
      return "a picture";
    case "Other":
      return previousIcon.description;

    default: {
      const exhaustive: never = previousIcon;

      return exhaustive;
    }
  }
}

function chooseUpdates(updates: readonly PlannedUpdate[], keys: ReadonlySet<string>) {
  const found = new Set<string>();

  const chosen = updates.flatMap((update): ChosenUpdate | readonly [] => {
    const { combined, command } = update;
    const combines = combined !== null && keys.has(combined.key);

    const leftovers =
      combined === null || combines
        ? update.leftovers.filter(({ change }) => keys.has(change.key))
        : [];

    if (!combines && leftovers.length === 0) {
      return [];
    }

    for (const key of [
      ...(combines ? [combined.key] : []),
      ...leftovers.map(({ change }) => change.key),
    ]) {
      found.add(key);
    }

    const { project } = command;

    return {
      update,
      combines,
      leftovers,
      change: {
        ...command,
        id: randomUUID(),
        project: project._tag === "New" ? { ...project, id: randomUUID() } : project,
        archive: leftovers.map(({ id }) => id),
      },
    };
  });

  return { chosen, outdated: [...keys.difference(found)] };
}

function leftoverProblem(id: string, { leftovers }: T3ChangeResult): T3ChangeNotMade | null {
  const outcome = leftovers.find((leftover) => leftover.id === id)?.outcome ?? "NotReached";

  switch (outcome) {
    case "Archived":
      return null;
    case "Refused":
      return { _tag: "Refused", detail: null };
    case "Unfinished":
    case "ProjectChanged":
    case "NotReached":
      return { _tag: outcome };

    default: {
      const exhaustive: never = outcome;

      return exhaustive;
    }
  }
}

function changesNotMade(chosen: ChosenUpdate, result: T3ChangeResult | undefined) {
  const { update, combines, leftovers } = chosen;
  const problem = result ? result.problem : { _tag: "NotReached" as const };

  if (!result || problem) {
    const reason = problem ?? { _tag: "NotReached" as const };

    return [
      ...(combines && update.combined ? [update.combined.key] : []),
      ...leftovers.map(({ change }) => change.key),
    ].map((key) => ({ key, reason }));
  }

  return leftovers.flatMap(({ id, change }) => {
    const reason = leftoverProblem(id, result);

    return reason ? { key: change.key, reason } : [];
  });
}

const isPictureProblem = (problem: NonNullable<T3ChangeResult["problem"]>) =>
  problem._tag === "InvalidPicture" || problem._tag === "PictureNotSaved";

const mayBePartlyMade = ({ problem }: T3ChangeResult, { change }: ChosenUpdate) =>
  problem !== null &&
  problem._tag !== "ProjectChanged" &&
  problem._tag !== "FolderUnavailable" &&
  (change.project._tag === "New" || !isPictureProblem(problem));

function stoppedDuring(
  { change }: ChosenUpdate,
  result: T3ChangeResult | undefined,
  stopped: T3Unavailable | null,
) {
  const answered = new Set(result?.leftovers.map(({ id }) => id));

  return (
    stopped !== null &&
    stopped !== "NotAllowed" &&
    (!result || (result.problem === null && change.archive.some((id) => !answered.has(id))))
  );
}

export class T3ProjectUpdates extends Context.Service<
  T3ProjectUpdates,
  {
    readonly plan: (owner: UserId) => Effect.Effect<T3ProjectsPlan, Failure>;
    readonly update: (
      caller: Caller,
      changes: readonly ChosenT3Changes[],
    ) => Stream.Stream<T3MachineResult, Failure>;
  }
>()("fleetfrog/T3ProjectUpdates") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const requests = yield* T3ProjectRequests;
      const feed = yield* FleetFeed;
      const audit = yield* AuditLog;
      const sql = yield* SqlClient.SqlClient;
      const services = yield* Effect.context<SqlClient.SqlClient | ProjectStore>();
      const scope = yield* Effect.scope;

      const readMachine = Effect.fnUntraced(function* (
        machine: Machine,
        fleet: Fleet,
        projects: readonly ProjectForT3[],
      ) {
        const clones = clonesOn(machine, fleet);
        const folders = foldersToRead(machine, clones, projects);
        const hasT3 = machine.t3CodeVersion !== null || machine.allowsT3Projects === true;

        if (folders.length === 0 || !hasT3) {
          return [];
        }

        const known = { machineId: machine.id, label: machineLabel(machine), clones };
        const early = problemBeforeAsking(machine);

        if (early) {
          return [{ ...known, projects: [], problem: early }];
        }

        const reply = yield* requests.ask(
          machine.id,
          T3ProjectsRequest.cases.Read.make({ folders }),
        );

        if (reply._tag === "Projects") {
          return [{ ...known, projects: reply.projects, problem: null }];
        }

        if (reply._tag === "Unavailable") {
          return reply.reason === "NotInstalled"
            ? []
            : [{ ...known, projects: [], problem: reply.reason }];
        }

        return [{ ...known, projects: [], problem: "NoAnswer" as const }];
      });

      const plan = Effect.fn("T3ProjectUpdates.plan")(function* (owner: UserId) {
        const projects = yield* readProjects(owner).pipe(Effect.provide(services));
        const fleet = yield* feed.current("admin");

        const machines = yield* Effect.forEach(
          fleet.machines,
          (machine) => readMachine(machine, fleet, projects),
          { concurrency: "unbounded" },
        );

        return planT3Projects(projects, machines.flat());
      });

      const record = Effect.fnUntraced(function* (
        caller: Caller,
        machineName: string,
        mainRepositories: ReadonlyMap<string, string>,
        chosen: ChosenUpdate,
        { notMade, confirmed }: { notMade: ReadonlySet<string>; confirmed: boolean },
      ) {
        const { update, combines, leftovers, change } = chosen;
        const { project, machineId } = update;
        const isNew = change.project._tag === "New";
        const archived = leftovers.filter(({ change: { key } }) => !notMade.has(key));
        const repository = mainRepositories.get(project.projectId);

        if (!combines && archived.length === 0) {
          return;
        }

        if (repository !== undefined) {
          yield* sql`insert into t3_main_repositories(owner,project_id,repository_key)
            select owner,project_id,${repository} from projects
            where owner=${caller.owner} and project_id=${project.projectId}
            on conflict (owner,project_id) do update set repository_key=excluded.repository_key`;
        }

        yield* audit.recordForOwner({
          owner: caller.owner,
          by: caller.by,
          event: {
            _tag: "ProjectMirrored",
            machineId,
            machineName,
            confirmed,
          },
          detail: {
            name: project.name,
            ...(combines && change.title !== null && { previousName: update.previousName }),
            mirrored: {
              added: isNew,
              restored: combines && change.restore,
              ...(combines && change.icon && !isNew && { previousIcon: describeIcon(chosen) }),
              folders: combines
                ? [
                    ...(change.project._tag === "New" ? [change.project.folder.path] : []),
                    ...change.folders.map(({ path }) => path),
                  ]
                : [],
              archived: archived.map(({ change: { title } }) => title),
            },
          },
        });
      }, sql.withTransaction);

      const updateMachine = Effect.fn("T3ProjectUpdates.updateMachine")(function* (
        caller: Caller,
        { page, updates, mainRepositories }: ReturnType<typeof planT3Projects>,
        { machineId, keys }: ChosenT3Changes,
      ): Effect.fn.Return<T3MachineResult["result"], StorageError> {
        const machine = page.machines.find((candidate) => candidate.machineId === machineId);

        if (!machine || machine.problem) {
          return { _tag: "Unavailable", problem: machine?.problem ?? "NotInstalled" };
        }

        const { chosen, outdated } = chooseUpdates(
          updates.filter((update) => update.machineId === machineId),
          new Set(keys),
        );

        if (!Arr.isReadonlyArrayNonEmpty(chosen)) {
          return { _tag: "PlanChanged" };
        }

        const reply = yield* requests.ask(
          machineId,
          T3ProjectsRequest.cases.Change.make({ changes: Arr.map(chosen, ({ change }) => change) }),
        );

        const recordChange = (
          each: ChosenUpdate,
          outcome: { notMade: ReadonlySet<string>; confirmed: boolean },
        ) => record(caller, machine.label, mainRepositories, each, outcome);

        if (reply._tag === "Unanswered" && reply.sent) {
          yield* Effect.forEach(
            chosen,
            (each) => recordChange(each, { notMade: new Set(), confirmed: false }),
            { discard: true },
          );
        }

        if (reply._tag !== "Changed") {
          return {
            _tag: "Unavailable",
            problem: T3ProjectsReply.guards.Unavailable(reply) ? reply.reason : "NoAnswer",
          };
        }

        const results = new Map(reply.results.map((result) => [result.id, result]));

        const outcomes = chosen.map((each) => ({
          each,
          result: results.get(each.change.id),
          notMade: changesNotMade(each, results.get(each.change.id)),
        }));

        const interrupted = outcomes.find(({ each, result }) =>
          stoppedDuring(each, result, reply.stopped),
        );

        for (const outcome of outcomes) {
          const { each, result, notMade } = outcome;

          const failed = notMade.filter(
            ({ reason }) => outcome !== interrupted || reason._tag !== "NotReached",
          );

          if (
            outcome === interrupted ||
            (result && (!result.problem || mayBePartlyMade(result, each)))
          ) {
            yield* recordChange(each, {
              notMade: new Set(failed.map(({ key }) => key)),
              confirmed: outcome !== interrupted && result?.problem === null,
            });
          }
        }

        return {
          _tag: "Updated",
          notMade: [
            ...outcomes.flatMap(({ notMade }) => notMade),
            ...outdated.map((key) => ({ key, reason: { _tag: "ProjectChanged" as const } })),
          ],
          stopped: reply.stopped,
        };
      });

      return {
        plan: (owner) => Effect.map(plan(owner), ({ page }) => page),
        update: (caller, changes) =>
          Stream.unwrap(
            Effect.gen(function* () {
              const results = yield* Queue.unbounded<T3MachineResult, Failure | Cause.Done>();

              yield* plan(caller.owner).pipe(
                Effect.flatMap((planned) =>
                  Effect.forEach(
                    changes,
                    (chosen) =>
                      updateMachine(caller, planned, chosen).pipe(
                        Effect.flatMap((result) =>
                          Queue.offer(results, { machineId: chosen.machineId, result }),
                        ),
                      ),
                    { concurrency: "unbounded", discard: true },
                  ),
                ),
                Queue.into(results),
                Effect.forkIn(scope),
              );

              return Stream.fromQueue(results);
            }),
          ),
      };
    }),
  );
}
