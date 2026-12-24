import { Schema } from "effect";

import { MachineFeatures } from "../domain/machineFeature.ts";
import { Id, Name, Revision, link } from "./projectFields.ts";
import { ProjectReference } from "./projectReference.ts";

export const ProjectCopy = Schema.Struct({
  machineId: Id,
  machine: Schema.String,
  path: Schema.String,
  worktree: Schema.NullOr(Schema.String),
  branch: Schema.NullOr(Schema.String),
  online: Schema.Boolean,
  archived: Schema.Boolean,
  observedAt: Schema.String,
});
export type ProjectCopy = typeof ProjectCopy.Type;

export const SavedLink = Schema.Struct({ ...link, revision: Revision });

export const ProjectLink = Schema.Struct({
  ...SavedLink.fields,
  copies: Schema.Array(ProjectCopy),
});
export type ProjectLink = typeof ProjectLink.Type;

export const Project = Schema.Struct({
  projectId: Id,
  name: Name,
  revision: Revision,
  links: Schema.Array(ProjectLink),
  references: Schema.Array(ProjectReference),
});
export type Project = typeof Project.Type;

export const ProjectSnapshot = Schema.Struct({
  projects: Schema.Array(Project),
  machines: Schema.Array(
    Schema.Struct({ machineId: Id, label: Schema.String, features: MachineFeatures }),
  ),
  repositories: Schema.Array(Schema.Struct({ key: Schema.String, label: Schema.String })),
});
export type ProjectSnapshot = typeof ProjectSnapshot.Type;
