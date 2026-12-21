import { createFileRoute } from "@tanstack/react-router";
import { Effect, Option, Schema } from "effect";

import { ProjectsPage } from "#/features/projects/ProjectsPage.tsx";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

const ProjectsSearch = Schema.Struct({
  filter: Schema.optionalKey(Schema.Literals(["changes", "out-of-sync"])),
  q: Schema.optionalKey(Schema.String),
  repo: Schema.optionalKey(RepositoryKey),
  machine: Schema.optionalKey(MachineId),
  path: Schema.optionalKey(Schema.String),
  tab: Schema.optional(Schema.Literal("about")).pipe(
    Schema.catchDecoding(() => Effect.succeed(Option.some(undefined))),
  ),
});

export const Route = createFileRoute("/_app/")({
  validateSearch: Schema.toStandardSchemaV1(ProjectsSearch),
  component: ProjectsPage,
});
