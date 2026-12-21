import { InMemory } from "@alchemy.run/domain/InMemory";
import { Cause, Context, Effect, Layer, Option, Schedule } from "effect";

import { ProjectError } from "@fleetfrog/protocol/projects";

import { HubConfig } from "../hubConfig.ts";
import { diagnostic } from "../hubTracing.ts";
import {
  EditProject,
  Handlers,
  OwnerProjects,
  ProjectRecord,
  Projects,
  pathLinkId,
  projectKey,
} from "./model.ts";

import type { UserId } from "@fleetfrog/protocol/domain/user";
import type { ProjectCommand, ProjectReceipt } from "@fleetfrog/protocol/projects";

import type { SavedProject } from "./model.ts";

export class ProjectStore extends Context.Service<
  ProjectStore,
  {
    readonly list: (owner: UserId) => Effect.Effect<readonly SavedProject[], ProjectError>;
    readonly exists: (owner: UserId, projectId: string) => Effect.Effect<boolean, ProjectError>;
    readonly forHistory: (owner: UserId) => Effect.Effect<readonly SavedProject[], ProjectError>;
    readonly execute: (
      owner: UserId,
      edit: ProjectCommand,
    ) => Effect.Effect<ProjectReceipt, ProjectError>;
  }
>()("fleetfrog/ProjectStore") {}

const unavailable = new ProjectError({ reason: "Unavailable" });
const conflict = new ProjectError({ reason: "Conflict" });

export const domainStore = Layer.effect(ProjectStore)(
  Effect.gen(function* () {
    const records = yield* ProjectRecord;
    const view = yield* OwnerProjects;

    const list = Effect.fn("Projects.list")(
      function* (owner: UserId) {
        const { complete } = yield* view.history;
        const projects = yield* view.get(owner).pipe(Effect.mapError(() => unavailable));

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
          const current = yield* records.get(projectKey(owner, projectId));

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
              const current = yield* records.get(projectKey(owner, projectId));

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

        const pathId = pathLinkId(edit);

        if (pathId) {
          const current = yield* records.get(projectKey(owner, projectId));

          if (!current || current === "deleted") {
            return yield* conflict;
          }

          if (
            current.awaitingFirstPath &&
            (edit._tag === "EditReference" ||
              !current.references.some(({ linkId }) => linkId === pathId)) &&
            !current.retired.includes(pathId) &&
            !(yield* list(owner)).some((item) => item.projectId === projectId)
          ) {
            return yield* unavailable;
          }
        }

        const receipt = yield* records
          .send(new EditProject({ owner, edit }), { commandId })
          .pipe(Effect.mapError(() => conflict));

        const saved = { projectId, commandId, revision: receipt.version };

        if (receipt.events.length === 0) {
          return { ...saved, status: "Unchanged" as const };
        }

        const status = yield* view.get(owner, { atLeast: receipt, timeout: "2 seconds" }).pipe(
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
        ? (yield* Effect.promise(() => import("./cluster.ts"))).clusterLayer
        : Projects.layer(Handlers).pipe(Layer.provide(InMemory));

    return domainStore.pipe(Layer.provide(platform));
  }),
);
