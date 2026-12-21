import { hash } from "node:crypto";

import { InMemory } from "@alchemy.run/domain/InMemory";
import { Cause, Context, Effect, Layer, Option, Schedule, Struct } from "effect";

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
import { ProjectError } from "@fleetfrog/protocol/projects";

import { HubConfig } from "../hubConfig.ts";
import { diagnostic } from "../hubTracing.ts";
import { clusterLayer } from "./cluster.ts";

import type { CommandIdReused } from "@alchemy.run/domain";

import type { DuplicateLink } from "@fleetfrog/domain/Project/DuplicateLink.rejection";
import type { LinkMissing } from "@fleetfrog/domain/Project/LinkMissing.rejection";
import type { ProjectMissing } from "@fleetfrog/domain/Project/ProjectMissing.rejection";
import type { RevisionConflict } from "@fleetfrog/domain/Project/RevisionConflict.rejection";
import type { SavedProject } from "@fleetfrog/domain/Project/SavedProject";
import type { UserId } from "@fleetfrog/protocol/domain/user";
import type { ProjectCommand, ProjectReceipt } from "@fleetfrog/protocol/projects";

const ownerKey = (owner: UserId) => hash("sha256", owner);
export type EditFailure =
  | ProjectError
  | CommandIdReused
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
    readonly list: (owner: UserId) => Effect.Effect<readonly SavedProject[], ProjectError>;
    readonly exists: (owner: UserId, projectId: string) => Effect.Effect<boolean, ProjectError>;
    readonly forHistory: (owner: UserId) => Effect.Effect<readonly SavedProject[], ProjectError>;
    readonly execute: (
      owner: UserId,
      edit: ProjectCommand,
    ) => Effect.Effect<ProjectReceipt, EditFailure>;
  }
>()("fleetfrog/ProjectStore") {}

const unavailable = new ProjectError({ reason: "Unavailable" });

export const domainStore = Layer.effect(ProjectStore)(
  Effect.gen(function* () {
    const records = yield* Project;
    const view = yield* OwnerProjects;

    const list = Effect.fn("Projects.list")(
      function* (owner: UserId) {
        const { complete } = yield* view.history;
        const projects = yield* view.get(ownerKey(owner)).pipe(Effect.mapError(() => unavailable));

        if (!complete) {
          return yield* unavailable;
        }

        return Option.getOrElse(projects, () => []);
      },
      Effect.retry({ schedule: Schedule.exponential("25 millis"), times: 6 }),
    );

    return ProjectStore.of({
      list,
      exists: Effect.fn("Projects.exists")(
        function* (owner, projectId) {
          const current = yield* records.get(projectKey(ownerKey(owner), projectId));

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
              const current = yield* records.get(projectKey(ownerKey(owner), projectId));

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

        const send = records.send(commandFor(owner, edit), { commandId });

        const receipt = yield* send.pipe(
          Effect.provideService(ProjectVisible, false),
          Effect.catchTag("ProjectNotVisible", () =>
            Effect.gen(function* () {
              if (!(yield* list(owner)).some((item) => item.projectId === projectId)) {
                return yield* unavailable;
              }

              return yield* send.pipe(
                Effect.provideService(ProjectVisible, true),
                Effect.catchTag("ProjectNotVisible", () => Effect.fail(unavailable)),
              );
            }),
          ),
        );

        const saved = { projectId, commandId, revision: receipt.version };

        if (edit._tag !== "Delete" && receipt.events.length === 0) {
          return { ...saved, status: "Unchanged" as const };
        }

        const status = yield* Effect.gen(function* () {
          yield* view.get(ownerKey(owner), { atLeast: receipt, timeout: "2 seconds" });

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
