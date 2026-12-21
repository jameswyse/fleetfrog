import { hash } from "node:crypto";

import { InMemory } from "@alchemy.run/domain/InMemory";
import {
  Cause,
  Context,
  Effect,
  Exit,
  FiberMap,
  Layer,
  Option,
  RcMap,
  Schedule,
  Stream,
  Struct,
  SubscriptionRef,
} from "effect";
import { ClusterError } from "effect/cluster";
import { RpcClientError } from "effect/rpc";

import { AddReference } from "@fleetfrog/domain/Project/AddReference.command";
import { CorrectRepository } from "@fleetfrog/domain/Project/CorrectRepository.command";
import { CreateProject } from "@fleetfrog/domain/Project/CreateProject.command";
import { DeleteProject } from "@fleetfrog/domain/Project/DeleteProject.command";
import { EditReference } from "@fleetfrog/domain/Project/EditReference.command";
import { EraseProject } from "@fleetfrog/domain/Project/EraseProject.rewrite";
import { LinkRepository } from "@fleetfrog/domain/Project/LinkRepository.command";
import { OwnerProjects } from "@fleetfrog/domain/Project/OwnerProjects.view";
import { Project } from "@fleetfrog/domain/Project/Project.aggregate";
import { projectKey } from "@fleetfrog/domain/Project/Project.id";
import { RemoveReference } from "@fleetfrog/domain/Project/RemoveReference.command";
import { RenameProject } from "@fleetfrog/domain/Project/RenameProject.command";
import { UnlinkRepository } from "@fleetfrog/domain/Project/UnlinkRepository.command";
import { Handlers, Projects } from "@fleetfrog/domain/Projects.model";
import { ProjectVisible } from "@fleetfrog/domain/ProjectVisible.context";
import { ProjectsUnavailable } from "@fleetfrog/protocol/dashboard/clientRpcs";

import { HubConfig } from "../hubConfig.ts";
import { diagnostic } from "../hubTracing.ts";
import { clusterLayer } from "./cluster.ts";

import type { CommandIdReused } from "@alchemy.run/domain";

import type { DuplicateLink } from "@fleetfrog/domain/Project/DuplicateLink.rejection";
import type { LinkMissing } from "@fleetfrog/domain/Project/LinkMissing.rejection";
import type { ProjectMissing } from "@fleetfrog/domain/Project/ProjectMissing.rejection";
import type { ProjectNotVisible } from "@fleetfrog/domain/Project/ProjectNotVisible.rejection";
import type { RevisionConflict } from "@fleetfrog/domain/Project/RevisionConflict.rejection";
import type { SavedProject } from "@fleetfrog/domain/Project/SavedProject";
import type { UserId } from "@fleetfrog/protocol/domain/user";
import type { ProjectCommand, ProjectReceipt } from "@fleetfrog/protocol/projects";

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
    case "RemoveReference":
      return new RemoveReference({ ...address, revision: edit.revision, linkId: edit.linkId });

    default: {
      const exhaustive: never = edit;

      return exhaustive;
    }
  }
}

export class ProjectStore extends Context.Service<
  ProjectStore,
  {
    readonly watch: (owner: UserId) => Stream.Stream<readonly SavedProject[], ProjectsUnavailable>;
    readonly list: (owner: UserId) => Effect.Effect<readonly SavedProject[], ProjectsUnavailable>;
    readonly exists: (
      owner: UserId,
      projectId: string,
    ) => Effect.Effect<boolean, ProjectsUnavailable>;
    readonly forHistory: (
      owner: UserId,
    ) => Effect.Effect<readonly SavedProject[], ProjectsUnavailable>;
    readonly execute: (
      owner: UserId,
      edit: ProjectCommand,
    ) => Effect.Effect<ProjectReceipt, EditFailure>;
  }
>()("fleetfrog/ProjectStore") {}

const unavailable = new ProjectsUnavailable();

function runnerFailure(defect: unknown) {
  if (
    (defect instanceof RpcClientError.RpcClientError && defect.reason._tag !== "RpcClientDefect") ||
    ClusterError.RunnerUnavailable.is(defect) ||
    ClusterError.EntityNotAssignedToRunner.is(defect) ||
    ClusterError.MailboxFull.is(defect) ||
    defect instanceof ClusterError.PersistenceError ||
    (defect instanceof Error && defect.constructor === Error)
  ) {
    return Effect.logError("The project runner couldn't complete the request.").pipe(
      Effect.annotateLogs({ reason: "RunnerFailure" }),
      Effect.andThen(Effect.fail(unavailable)),
    );
  }

  return Effect.die(defect);
}

export const domainStore = Layer.effect(ProjectStore)(
  Effect.gen(function* () {
    const records = yield* Project;
    const view = yield* OwnerProjects;

    const read = (owner: UserId, projectId: string) =>
      records.get(projectKey(ownerKey(owner), projectId)).pipe(Effect.catchDefect(runnerFailure));

    const list = Effect.fn("Projects.list")(
      function* (owner: UserId) {
        const { complete } = yield* view.history;
        const projects = yield* view.get(ownerKey(owner)).pipe(Effect.mapError(() => unavailable));

        if (!complete) {
          return yield* unavailable;
        }

        return Option.getOrElse(projects, () => []);
      },
      Effect.catchDefect(runnerFailure),
      Effect.retry({ schedule: Schedule.exponential("25 millis"), times: 6 }),
    );

    const expired = Symbol("needs aggregate check");
    type PendingRevision = {
      awaitingView: number;
      readonly commands: Set<string | typeof expired>;
    };
    const pendingProjects = new Map<UserId, Map<string, PendingRevision>>();

    function projected(owner: UserId, projectId: string, pending: PendingRevision) {
      const ids = pendingProjects.get(owner);

      if (ids?.get(projectId) !== pending) {
        return;
      }

      ids.delete(projectId);

      if (!ids.size) {
        pendingProjects.delete(owner);
      }
    }

    const reconcile = Effect.fnUntraced(function* (
      owner: UserId,
      projectId: string,
      projects: readonly SavedProject[],
    ) {
      const current = yield* read(owner, projectId).pipe(
        Effect.interruptible,
        Effect.timeout("3 seconds"),
        Effect.mapError(() => unavailable),
      );

      const saved = current && current !== "deleted" ? current : undefined;
      const before = projects.find((item) => item.projectId === projectId);

      if (before?.revision === saved?.revision) {
        return projects;
      }

      const other = projects.filter((item) => item.projectId !== projectId);

      return saved ? [...other, saved] : other;
    });

    const feeds = yield* RcMap.make({
      lookup: Effect.fnUntraced(
        function* (owner: UserId) {
          const pending = Array.from(pendingProjects.get(owner) ?? []);
          let projects = yield* list(owner);

          for (const [id, entry] of pending) {
            const next = yield* reconcile(owner, id, projects);

            if (next === projects) {
              projected(owner, id, entry);
            }

            projects = next;
          }

          return yield* SubscriptionRef.make<readonly SavedProject[] | null>(projects);
        },
        Effect.timeout("5 seconds"),
        Effect.mapError(() => unavailable),
      ),
    });

    const refresh = Effect.fnUntraced(function* (
      owner: UserId,
      projectId: string,
      key: string,
      revision?: number,
    ) {
      const revisions = pendingProjects.get(owner) ?? new Map<string, PendingRevision>();
      const previous = revisions.get(projectId);
      const commands = previous?.commands ?? new Set<string | typeof expired>();

      if (revision === undefined) {
        commands.add(key);
      } else {
        commands.delete(key);
      }

      const awaitingView = Math.max(previous?.awaitingView ?? 0, revision ?? 0);
      pendingProjects.set(owner, revisions.set(projectId, { awaitingView, commands }));

      const active = yield* RcMap.getOption(feeds, owner).pipe(
        Effect.option,
        Effect.map(Option.flatten),
      );

      if (Option.isSome(active)) {
        yield* SubscriptionRef.updateEffect(active.value, (projects) =>
          projects
            ? reconcile(owner, projectId, projects).pipe(
                Effect.option,
                Effect.map(Option.getOrNull),
              )
            : Effect.succeed(null),
        );
      }
    }, Effect.scoped);

    const checks = yield* FiberMap.make<string>();

    const recheck = Schedule.min([
      Schedule.exponential("250 millis"),
      Schedule.spaced("30 seconds"),
    ]);

    const unconfirmed = Effect.fnUntraced(function* (
      owner: UserId,
      projectId: string,
      key: string,
    ) {
      yield* refresh(owner, projectId, key);
      yield* FiberMap.run(
        checks,
        key,
        Stream.fromSchedule(recheck).pipe(
          Stream.take(10),
          Stream.runForEach(() => refresh(owner, projectId, key)),
          Effect.andThen(
            Effect.sync(() => {
              const commands = pendingProjects.get(owner)?.get(projectId)?.commands;

              if (commands?.delete(key)) {
                commands.add(expired);
              }
            }),
          ),
        ),
      );
    });

    return ProjectStore.of({
      list,
      watch: (owner) =>
        Stream.unwrap(
          Effect.gen(function* () {
            const feed = yield* RcMap.get(feeds, owner);

            return SubscriptionRef.changes(feed).pipe(
              Stream.changesWith((previous, next) => previous === next),
              Stream.mapEffect((projects) =>
                projects ? Effect.succeed(projects) : Effect.fail(unavailable),
              ),
            );
          }),
        ).pipe(Stream.withSpan("Projects.watch")),
      exists: Effect.fn("Projects.exists")(
        function* (owner, projectId) {
          const current = yield* read(owner, projectId);

          return current !== null && current !== "deleted";
        },
        Effect.timeout("5 seconds"),
        Effect.mapError(() => unavailable),
      ),
      forHistory: Effect.fn("Projects.forHistory")(
        function* (owner) {
          const projects = yield* list(owner);

          if (projects.length === 0) {
            return yield* unavailable;
          }

          yield* Effect.forEach(
            projects,
            Effect.fnUntraced(function* ({ projectId, revision }) {
              const current = yield* read(owner, projectId);

              return yield* current !== "deleted" && current?.revision === revision
                ? Effect.void
                : Effect.fail(unavailable);
            }),
            { concurrency: 4, discard: true },
          );

          return projects;
        },
        Effect.timeout("5 seconds"),
        Effect.mapError(() => unavailable),
      ),
      execute: Effect.fn(
        "Projects.commit",
        diagnostic("commit"),
      )(function* (owner, edit) {
        const { projectId, commandId } = edit;
        const checkKey = `${projectKey(ownerKey(owner), projectId)}:${commandId}`;

        const send = records.send(commandFor(owner, edit), { commandId });

        const receipt = yield* send.pipe(
          Effect.provideService(ProjectVisible, false),
          Effect.catchTag("ProjectNotVisible", (pending) =>
            Effect.gen(function* () {
              if (
                !(yield* view.history).complete ||
                !(yield* list(owner)).some((item) => item.projectId === projectId)
              ) {
                return yield* Effect.fail(pending);
              }

              return yield* send.pipe(Effect.provideService(ProjectVisible, true));
            }),
          ),
          Effect.onExit((exit) => {
            if (Exit.isSuccess(exit)) {
              return Effect.andThen(
                FiberMap.remove(checks, checkKey),
                exit.value.events.length > 0 || edit._tag === "Delete"
                  ? refresh(owner, projectId, checkKey, exit.value.version)
                  : Effect.void,
              );
            }

            return Cause.hasInterrupts(exit.cause) || Cause.hasDies(exit.cause)
              ? unconfirmed(owner, projectId, checkKey)
              : Effect.void;
          }),
          Effect.catchDefect(runnerFailure),
        );

        const saved = { projectId, commandId, revision: receipt.version };

        if (edit._tag !== "Delete" && receipt.events.length === 0) {
          const pending = pendingProjects.get(owner)?.get(projectId);

          if (
            pending?.commands.delete(checkKey) &&
            !pending.commands.size &&
            !pending.awaitingView
          ) {
            projected(owner, projectId, pending);
          }

          return { ...saved, status: "Unchanged" as const };
        }

        const status = yield* Effect.gen(function* () {
          yield* view.get(ownerKey(owner), { atLeast: receipt, timeout: "2 seconds" });

          const pending = pendingProjects.get(owner)?.get(projectId);

          if (pending && pending.awaitingView <= receipt.version) {
            pending.awaitingView = 0;

            if (!pending.commands.size) {
              projected(owner, projectId, pending);
            }
          }

          if (edit._tag === "Delete") {
            yield* records.rewritten({
              stream: receipt.stream,
              rewriteId: EraseProject.rewriteName,
              changed: receipt.version,
            });
          }
        }).pipe(
          Effect.timeout("2 seconds"),
          Effect.withSpan("Projects.view", diagnostic("step")),
          Effect.catchCauseIf(
            (cause) => !Cause.hasInterrupts(cause),
            () => Effect.fail(unavailable),
          ),
          Effect.match({
            onSuccess: () => "Saved" as const,
            onFailure: () => "CatchingUp" as const,
          }),
        );

        return { ...saved, status };
      }),
    });
  }),
);

export const configuredStore = Layer.unwrap(
  Effect.gen(function* () {
    const { projects } = yield* HubConfig;

    const platform =
      projects === "cluster"
        ? clusterLayer
        : Projects.layer(Handlers).pipe(Layer.provide(InMemory));

    return domainStore.pipe(Layer.provide(platform));
  }),
);
