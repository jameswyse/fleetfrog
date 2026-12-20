import { InMemory } from "@alchemy.run/domain/InMemory";
import { Cause, Context, Effect, Layer, Option } from "effect";

import { ProjectError } from "@fleetfrog/protocol/projects";

import { HubConfig } from "../hubConfig.ts";
import { EditProject, Handlers, OwnerProjects, ProjectRecord, Projects } from "./model.ts";

import type { UserId } from "@fleetfrog/protocol/domain/user";
import type { ProjectCommand, ProjectReceipt } from "@fleetfrog/protocol/projects";

import type { SavedProject } from "./model.ts";

export class ProjectStore extends Context.Service<
  ProjectStore,
  {
    readonly list: (owner: UserId) => Effect.Effect<readonly SavedProject[], ProjectError>;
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

    return ProjectStore.of({
      list: Effect.fn("Projects.list")(function* (owner) {
        const projects = yield* view.get(owner).pipe(Effect.mapError(() => unavailable));

        return Option.getOrElse(projects, () => []);
      }),
      execute: Effect.fn("Projects.commit")(function* (owner, edit) {
        const { projectId, commandId } = edit;

        const receipt = yield* records
          .send(new EditProject({ owner, edit }), { commandId })
          .pipe(Effect.mapError(() => conflict));

        const saved = { projectId, commandId, revision: receipt.version };

        if (receipt.events.length === 0) {
          return { ...saved, status: "Unchanged" as const };
        }

        const status = yield* view.get(owner, { atLeast: receipt, timeout: "2 seconds" }).pipe(
          Effect.timeout("2 seconds"),
          Effect.withSpan("Projects.view"),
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
