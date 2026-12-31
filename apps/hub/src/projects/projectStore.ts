import { hash, randomUUID } from "node:crypto";

import { InMemory } from "@alchemy.run/domain/InMemory";
import {
  Array,
  Context,
  Effect,
  Layer,
  Option,
  PubSub,
  Queue,
  Result,
  Schedule,
  Schema,
  type Scope,
  Stream,
  Struct,
} from "effect";
import { ClusterError } from "effect/cluster";
import { RpcClientError } from "effect/rpc";
import { SqlClient } from "effect/sql";

import { AdmissionRevision } from "@fleetfrog/domain/AdmissionRevision.context";
import { AddReference } from "@fleetfrog/domain/Project/AddReference.command";
import { CorrectRepository } from "@fleetfrog/domain/Project/CorrectRepository.command";
import { CreateProject } from "@fleetfrog/domain/Project/CreateProject.command";
import { DeleteProject } from "@fleetfrog/domain/Project/DeleteProject.command";
import { EditReference } from "@fleetfrog/domain/Project/EditReference.command";
import { EraseProject } from "@fleetfrog/domain/Project/EraseProject.rewrite";
import { LinkRepository } from "@fleetfrog/domain/Project/LinkRepository.command";
import { OrderServices } from "@fleetfrog/domain/Project/OrderServices.command";
import { OwnerProjects } from "@fleetfrog/domain/Project/OwnerProjects.view";
import { Project, evolveProject } from "@fleetfrog/domain/Project/Project.aggregate";
import { projectKey } from "@fleetfrog/domain/Project/Project.id";
import { RemoveReference } from "@fleetfrog/domain/Project/RemoveReference.command";
import { RenameProject } from "@fleetfrog/domain/Project/RenameProject.command";
import { SavedProject } from "@fleetfrog/domain/Project/SavedProject";
import { UnlinkRepository } from "@fleetfrog/domain/Project/UnlinkRepository.command";
import { Handlers, Projects } from "@fleetfrog/domain/Projects.model";
import {
  Denied,
  ProjectsUnavailable,
  type CurrentCaller,
} from "@fleetfrog/protocol/dashboard/clientRpcs";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { ProjectCommand, type ProjectReceipt } from "@fleetfrog/protocol/projects";

import { AuditLog, Requester, requesterOf } from "../activity/auditLog.ts";
import { ChangeNotices } from "../dashboard/changeNotices.ts";
import { lockHistory } from "../history/lockHistory.ts";
import { matchSessions, undoMovesInto } from "../history/matchSessions.ts";
import { HubConfig } from "../hubConfig.ts";
import { diagnostic, traceJob } from "../hubTracing.ts";
import { keepProjectFolder } from "../library/keepProjectFolder.ts";
import { lockLibrary } from "../library/libraryTree.ts";
import { JsonColumn } from "../persistence/database.ts";
import {
  isStorageError,
  logStorageFailure,
  type StorageError,
} from "../persistence/storageFailure.ts";
import { describeEdit, type ProjectEntry } from "./describeEdit.ts";
import { listProjects } from "./projectAccess.ts";
import { projectRunner } from "./projectRunner.ts";
import { finishAppearance } from "./saveAppearance.ts";

import type { CommandIdReused } from "@alchemy.run/domain";

import type { DuplicateLink } from "@fleetfrog/domain/Project/DuplicateLink.rejection";
import type { LinkMissing } from "@fleetfrog/domain/Project/LinkMissing.rejection";
import type { ProjectMissing } from "@fleetfrog/domain/Project/ProjectMissing.rejection";
import type { ProjectNotVisible } from "@fleetfrog/domain/Project/ProjectNotVisible.rejection";
import type { RevisionConflict } from "@fleetfrog/domain/Project/RevisionConflict.rejection";

const ownerKey = (owner: UserId) => hash("sha256", owner);
export type EditFailure =
  | ProjectsUnavailable
  | CommandIdReused
  | ProjectNotVisible
  | ProjectMissing
  | LinkMissing
  | DuplicateLink
  | RevisionConflict;

function commandFor(user: UserId, edit: ProjectCommand) {
  const address = { owner: ownerKey(user), projectId: edit.projectId };

  switch (edit._tag) {
    case "Create":
      return new CreateProject({ ...address, name: edit.name });
    case "Delete":
      return new DeleteProject({ ...address, revision: edit.revision });
    case "Rename":
      return new RenameProject({ ...address, name: edit.name, revision: edit.revision });
    case "Link":
      return new LinkRepository({
        ...address,
        link: Struct.omit(edit, ["_tag", "projectId", "commandId"]),
      });
    case "Correct":
      return new CorrectRepository({
        ...address,
        revision: edit.revision,
        link: Struct.omit(edit, ["_tag", "projectId", "commandId", "revision"]),
      });
    case "Unlink":
      return new UnlinkRepository({ ...address, revision: edit.revision, linkId: edit.linkId });
    case "AddReference":
      return new AddReference({
        ...address,
        reference: Struct.omit(edit, ["_tag", "projectId", "commandId"]),
      });
    case "EditReference":
      return new EditReference({
        ...address,
        revision: edit.revision,
        reference: Struct.omit(edit, ["_tag", "projectId", "commandId", "revision"]),
      });
    case "OrderServices":
      return new OrderServices({ ...address, revision: edit.revision, linkIds: edit.linkIds });
    case "RemoveReference":
      return new RemoveReference({ ...address, revision: edit.revision, linkId: edit.linkId });

    default: {
      const exhaustive: never = edit;

      return exhaustive;
    }
  }
}

type ReadFailure = StorageError | ProjectsUnavailable;
type Caller = CurrentCaller["Service"];

interface AccountRemoval {
  readonly _tag: "AccountRemoval";
  readonly owner: UserId;
  readonly projects: Effect.Effect<readonly SavedProject[], ReadFailure>;
}

type Writer = Caller | AccountRemoval;

export class ProjectStore extends Context.Service<
  ProjectStore,
  {
    readonly requireReady: Effect.Effect<void, ProjectsUnavailable>;
    readonly available: Effect.Effect<void, ProjectsUnavailable>;
    readonly directoryChanged: (owner: UserId) => Effect.Effect<void>;
    readonly watch: (owner: UserId) => Stream.Stream<readonly SavedProject[], ReadFailure>;
    readonly list: (owner: UserId) => Effect.Effect<readonly SavedProject[], ReadFailure>;
    readonly removing: ReadonlyMap<UserId, string | null>;
    readonly beginRemoval: (
      owner: UserId,
      requestId?: string,
    ) => Effect.Effect<AccountRemoval, ProjectsUnavailable, Scope.Scope>;
    readonly approveDeletion: (
      caller: Extract<Caller, { _tag: "Owner" }>,
      projectId: string,
      revision: number,
    ) => Effect.Effect<void, ProjectsUnavailable | StorageError | Effect.Error<Caller["projects"]>>;
    readonly execute: (
      caller: Writer,
      edit: ProjectCommand,
    ) => Effect.Effect<
      ProjectReceipt,
      EditFailure | StorageError | Effect.Error<Caller["projects"]>
    >;
  }
>()("fleetfrog/ProjectStore") {}

const Pending = Schema.Struct({
  owner: UserId,
  project_id: Schema.String,
  saved: Schema.NullOr(JsonColumn(SavedProject)),
  pending: JsonColumn(ProjectCommand),
  attempt: Schema.String,
  pending_by: Schema.NullOr(JsonColumn(Requester)),
}).check(
  Schema.makeFilter(
    (row) =>
      row.pending.projectId === row.project_id &&
      (!row.saved || row.saved.projectId === row.project_id),
  ),
);
type Pending = typeof Pending.Type;
const decodePending = Schema.decodeUnknownEffect(Pending);

const decodeEnding = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ name: Schema.NullOr(Schema.String) })),
);

const encodeRequester = Schema.encodeSync(JsonColumn(Requester));

const unavailable = new ProjectsUnavailable();

function runnerFailure(defect: unknown) {
  if (
    (defect instanceof RpcClientError.RpcClientError && defect.reason._tag !== "RpcClientDefect") ||
    ClusterError.RunnerUnavailable.is(defect) ||
    ClusterError.EntityNotAssignedToRunner.is(defect) ||
    ClusterError.MailboxFull.is(defect) ||
    defect instanceof ClusterError.PersistenceError
  ) {
    return Effect.logError("The project runner couldn't complete the request.").pipe(
      Effect.annotateLogs({
        reason: defect instanceof RpcClientError.RpcClientError ? defect.reason._tag : defect._tag,
      }),
      Effect.andThen(Effect.fail(unavailable)),
    );
  }

  return Effect.die(new Error("The project runner failed.")).pipe(
    Effect.tapDefect(() =>
      Effect.logError("Unexpected project runner defect.").pipe(
        Effect.annotateLogs({ reason: defect instanceof Error ? "Error" : "Unknown" }),
      ),
    ),
  );
}

export const domainStore = Layer.effect(ProjectStore)(
  Effect.gen(function* () {
    const records = yield* Project;
    const view = yield* OwnerProjects;

    const sql = yield* SqlClient.SqlClient;
    const config = yield* HubConfig;
    const audit = yield* AuditLog;
    const notices = yield* ChangeNotices;

    const updates = yield* PubSub.unbounded<{ owner: UserId; uncertain: boolean }>();

    const wake = yield* Queue.sliding<void>(1);

    const installations = sql`select seeded,storage from project_installation`.pipe(
      Effect.flatMap(
        Schema.decodeUnknownEffect(
          Schema.Array(
            Schema.Struct({
              storage: Schema.Literals(["memory", "cluster"]),
              seeded: Schema.Boolean,
            }),
          ),
        ),
      ),
    );

    const [installation] = yield* installations;
    const matches = !installation || installation.storage === config.projects;
    let ready = matches && (!installation || installation.seeded);

    const read = (owner: UserId, id: string) =>
      records.get(projectKey(ownerKey(owner), id)).pipe(
        Effect.map((value) => (value === "deleted" ? null : value)),
        Effect.filterOrFail(
          (value) => !value || value.projectId === id,
          () => unavailable,
        ),
        Effect.catchDefect(runnerFailure),
        Effect.timeoutOrElse({ duration: "5 seconds", orElse: () => Effect.fail(unavailable) }),
      );

    const seed = Effect.gen(function* () {
      if (!matches) {
        return yield* unavailable;
      }

      const [current] = yield* installations;

      if (current?.seeded) {
        ready = true;

        return undefined;
      }

      const projects: Array<{ owner: UserId; project_id: string; saved: string }> = [];

      if (config.projects === "cluster") {
        const history = yield* view.history.pipe(Effect.timeout("5 seconds"));

        if (!history.complete) {
          return yield* unavailable;
        }

        const owners = yield* sql`select id from users`.pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ id: UserId })))),
        );

        for (const { id: owner } of owners) {
          const listed = yield* view.get(ownerKey(owner)).pipe(
            Effect.mapError(() => unavailable),
            Effect.timeout("5 seconds"),
          );

          for (const { projectId } of Option.getOrElse(listed, () => [])) {
            const saved = yield* read(owner, projectId);

            if (saved) {
              projects.push({ owner, project_id: projectId, saved: JSON.stringify(saved) });
            }
          }
        }
      }

      yield* sql.withTransaction(
        Effect.gen(function* () {
          for (const batch of Array.chunksOf(projects, 1000)) {
            yield* sql`insert into projects ${sql.insert(batch)}`;
          }

          yield* sql`delete from project_appearance a where not exists(select 1 from projects p where p.owner=a.owner and p.project_id=a.project_id)`;
          yield* sql`alter table project_appearance validate constraint appearance_project`;
          yield* sql`update project_installation set seeded=true`;
        }),
      );
      ready = true;

      return undefined;
    }).pipe(Effect.catchDefect(runnerFailure));

    const requireReady = Effect.suspend(() => (ready ? Effect.void : Effect.fail(unavailable)));

    const available = requireReady.pipe(
      Effect.andThen(() => view.get("availability")),
      Effect.asVoid,
      Effect.catchDefect(runnerFailure),
      Effect.timeout("5 seconds"),
      Effect.mapError(() => unavailable),
    );

    const list = Effect.fnUntraced(function* (owner: UserId) {
      return yield* requireReady.pipe(
        Effect.andThen(listProjects(owner)),
        Effect.provideService(SqlClient.SqlClient, sql),
      );
    });

    const removing = new Map<UserId, string | null>();

    const reserve = Effect.fnUntraced(function* (caller: Writer, edit: ProjectCommand) {
      const { owner } = caller;

      if (caller._tag === "Owner") {
        yield* caller.write;
      } else if (
        caller._tag === "Grant" &&
        (edit._tag === "Delete" || "appearance" in edit || caller.access !== "edit")
      ) {
        return yield* new Denied();
      }

      yield* sql`select id from users where id=${owner} for no key update`;

      if (caller._tag === "AccountRemoval") {
        if (!removing.has(owner) || edit._tag !== "Delete") {
          return yield* new Denied();
        }
      } else if (removing.has(owner)) {
        return yield* unavailable;
      }

      if (caller._tag === "Grant") {
        yield* caller.projects;
      }

      const by = caller._tag === "AccountRemoval" ? null : encodeRequester(requesterOf(caller));

      const [row] = yield* sql`insert into projects(owner,project_id,pending,attempt,pending_by)
        values(${owner},${edit.projectId},${JSON.stringify(edit)},${randomUUID()},${by})
        on conflict(owner,project_id) do update
          set pending=excluded.pending,attempt=excluded.attempt,pending_by=excluded.pending_by
        where projects.pending is null returning owner,project_id,saved,pending,attempt,pending_by`.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(Pending))),
      );

      return row;
    }, sql.withTransaction);

    const matchOwnerSessions = (owner: UserId) =>
      matchSessions(owner).pipe(Effect.provideService(SqlClient.SqlClient, sql));

    const finishProject = Effect.fnUntraced(function* (
      { owner, project_id: projectId, attempt, pending_by: by, pending }: Pending,
      saved: SavedProject | null,
      entry: ProjectEntry | null,
    ) {
      if (!saved) {
        yield* sql`lock table users in row exclusive mode`;
        yield* lockLibrary(owner).pipe(Effect.provideService(SqlClient.SqlClient, sql));
      }

      yield* sql`select id from users where id=${owner} for no key update`;
      yield* lockHistory(owner).pipe(Effect.provideService(SqlClient.SqlClient, sql));

      const recordFinished = (finished: readonly unknown[]) =>
        finished.length > 0 && entry !== null
          ? audit.recordForOwner({ owner, by, ...entry })
          : Effect.void;

      if (saved) {
        const finished = yield* sql`update projects
          set saved=${JSON.stringify(saved)},pending=null,attempt=null,pending_by=null
          where owner=${owner} and project_id=${projectId} and attempt=${attempt} returning 1`.pipe(
          Effect.tap(recordFinished),
        );

        yield* matchOwnerSessions(owner);

        if ("appearance" in pending) {
          return yield* finishAppearance(
            sql,
            owner,
            projectId,
            pending.appearance,
            finished.length && entry ? "saved" : "replayed",
          );
        }

        return undefined;
      }

      yield* sql`update users set directory_revision=directory_revision+1 where id=${owner}
      and exists (select 1 from project_appearance a join projects p using(owner,project_id)
        where a.owner=${owner} and a.project_id=${projectId} and p.attempt=${attempt})`;

      const [ending] = yield* sql`select saved::json->>'name' as name from projects
        where owner=${owner} and project_id=${projectId} and attempt=${attempt} for update`.pipe(
        Effect.flatMap(decodeEnding),
      );

      if (ending) {
        yield* keepProjectFolder(owner, projectId, ending.name ?? "").pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
        );
      }

      yield* sql`delete from projects
        where owner=${owner} and project_id=${projectId} and attempt=${attempt} returning 1`.pipe(
        Effect.flatMap(recordFinished),
      );
      yield* undoMovesInto(owner, projectId).pipe(Effect.provideService(SqlClient.SqlClient, sql));

      yield* matchOwnerSessions(owner);

      return undefined;
    });

    const settle = Effect.fn("Projects.commit", diagnostic("commit"))(
      function* (row: Pending) {
        const { owner, pending: edit, saved } = row;
        const { commandId, projectId } = edit;
        const revision = saved?.revision ?? 0;

        const answer = yield* records
          .send(commandFor(owner, edit), { commandId })
          .pipe(
            Effect.provideService(AdmissionRevision, revision),
            Effect.result,
            Effect.catchDefect(runnerFailure),
          );

        let next = saved;

        if (Result.isFailure(answer)) {
          if (
            answer.failure._tag === "ProjectNotVisible" ||
            (saved && answer.failure._tag === "ProjectMissing")
          ) {
            next = yield* read(owner, projectId);
          }
        } else {
          const { version, events } = answer.success;

          if (edit._tag === "Delete") {
            next = null;
          } else if (!saved) {
            next = yield* read(owner, projectId);
          } else if (version > revision) {
            const [event] = events;

            if (version === revision + 1 && events.length === 1 && event) {
              const evolved = evolveProject(saved, event, { seq: version });
              next = evolved === "deleted" ? null : evolved;
            } else {
              next = yield* read(owner, projectId);
            }
          }
        }

        const entry = Result.isSuccess(answer) ? describeEdit(edit, saved, next) : null;

        const directoryRevision = yield* finishProject(row, next, entry).pipe(
          sql.withTransaction,
          Effect.tap(notices.publish(owner, ["saves", "sessions"])),
          Effect.onExit((exit) =>
            PubSub.publish(updates, {
              owner,
              uncertain: exit._tag === "Failure",
            }),
          ),
          Effect.withSpan("Projects.view", diagnostic("step")),
        );

        return { answer, directoryRevision };
      },
      Effect.timeoutOrElse({ duration: "8 seconds", orElse: () => Effect.fail(unavailable) }),
    );

    const projectsForRemoval = Effect.fnUntraced(function* (owner: UserId) {
      yield* requireReady;

      yield* sql`select id from users where id=${owner} for no key update`;

      const pending =
        yield* sql`select owner,project_id,saved,pending,attempt,pending_by from projects
        where owner=${owner} and pending is not null`;

      for (const row of pending) {
        yield* settle(yield* decodePending(row));
      }

      return yield* list(owner);
    });

    const backoff = Schedule.min([
      Schedule.exponential("250 millis"),
      Schedule.spaced("30 seconds"),
    ]);

    const recover = Effect.gen(function* () {
      if (!ready) {
        yield* seed;
      }

      const rows =
        yield* sql`select owner,project_id,saved,pending,attempt,pending_by from projects where pending is not null`;

      const results = yield* Effect.forEach(
        rows,
        (row) =>
          decodePending(row).pipe(
            Effect.flatMap((pending) =>
              settle(pending).pipe(Effect.annotateLogs({ projectId: pending.project_id })),
            ),
            Effect.tapError((error) =>
              isStorageError(error)
                ? logStorageFailure(error)
                : Effect.logError("Unable to recover a project edit."),
            ),
            Effect.exit,
          ),
        { concurrency: 4 },
      );

      return results.every((result) => result._tag === "Success");
    }).pipe(
      traceJob("Projects.recover"),
      Effect.catch((error) =>
        (isStorageError(error)
          ? logStorageFailure(error)
          : Effect.logError("Project recovery needs the runner.").pipe(
              Effect.annotateLogs({ reason: error._tag }),
            )
        ).pipe(Effect.as(false)),
      ),
      Effect.catchDefect(() =>
        Effect.logError("Unexpected project recovery defect. Retrying.").pipe(Effect.as(false)),
      ),
      Effect.repeat({ schedule: backoff, until: (done) => done }),
    );

    if (!ready || (yield* sql`select 1 from projects where pending is not null limit 1`).length) {
      yield* Queue.offer(wake, undefined);
    }

    yield* Queue.take(wake).pipe(
      Effect.timeoutOption("30 seconds"),
      Effect.andThen(recover),
      Effect.forever,
      Effect.forkScoped,
    );

    return ProjectStore.of({
      requireReady,
      available,
      list,
      removing,
      beginRemoval: Effect.fn("ProjectStore.beginRemoval")((owner, requestId) =>
        Effect.acquireRelease(
          Effect.gen(function* () {
            if (removing.has(owner)) {
              return yield* unavailable;
            }

            removing.set(owner, requestId ?? null);

            return { _tag: "AccountRemoval", owner, projects: projectsForRemoval(owner) } as const;
          }),
          () => Effect.sync(() => removing.delete(owner)),
        ),
      ),
      directoryChanged: Effect.fn("ProjectStore.directoryChanged")((owner: UserId) =>
        Effect.asVoid(PubSub.publish(updates, { owner, uncertain: false })),
      ),
      watch: (owner) =>
        Stream.unwrap(
          Effect.gen(function* () {
            const subscription = yield* PubSub.subscribe(updates);

            return Stream.fromSubscription(subscription).pipe(
              Stream.filter((change) => change.owner === owner),
              Stream.prepend([{ owner, uncertain: true }]),
              Stream.mapEffect(
                Effect.fnUntraced(function* ({ uncertain }) {
                  if (uncertain) {
                    yield* sql`select 1 from projects where owner=${owner} for share`;
                  }

                  return yield* list(owner);
                }),
              ),
            );
          }),
        ).pipe(Stream.withSpan("Projects.watch")),
      approveDeletion: Effect.fn("ProjectStore.approveDeletion")(
        function* (caller, projectId, revision) {
          yield* available;

          const row = yield* reserve(caller, {
            _tag: "Delete",
            projectId,
            revision,
            commandId: randomUUID(),
          });

          if (!row) {
            return yield* unavailable;
          }

          return yield* sql.afterCommit(
            settle(row).pipe(
              Effect.catchCause(() => Queue.offer(wake, undefined)),
              Effect.asVoid,
            ),
          );
        },
      ),
      execute: Effect.fnUntraced(function* (caller, edit) {
        yield* requireReady;

        const { answer: result, directoryRevision } = yield* reserve(caller, edit).pipe(
          Effect.repeat({
            schedule: Schedule.spaced("50 millis"),
            until: (row) => row !== undefined,
          }),
          Effect.flatMap((row) => (row ? settle(row) : Effect.fail(unavailable))),
          Effect.onError(() => Queue.offer(wake, undefined)),
        );

        if (Result.isFailure(result)) {
          return yield* result.failure;
        }

        const receipt = result.success;

        const saved = {
          projectId: edit.projectId,
          commandId: edit.commandId,
          revision: receipt.version,
          ...(directoryRevision !== undefined && { directoryRevision }),
        };

        if (edit._tag !== "Delete") {
          return {
            ...saved,
            status: receipt.events.length ? ("Saved" as const) : ("Unchanged" as const),
          };
        }

        const status = yield* records
          .rewritten({
            stream: receipt.stream,
            rewriteId: EraseProject.rewriteName,
            changed: receipt.version,
          })
          .pipe(
            Effect.catchDefect(runnerFailure),
            Effect.timeout("2 seconds"),
            Effect.match({
              onSuccess: () => "Saved" as const,
              onFailure: () => "CatchingUp" as const,
            }),
          );

        return { ...saved, status };
      }),
    });
  }),
).pipe(Layer.provide(ChangeNotices.layer), Layer.provideMerge(AuditLog.layer));

export const configuredStore = Layer.unwrap(
  Effect.gen(function* () {
    const { projects } = yield* HubConfig;

    const platform =
      projects === "cluster"
        ? projectRunner
        : Projects.layer(Handlers).pipe(Layer.provide(InMemory));

    return domainStore.pipe(Layer.provide(platform));
  }),
);
