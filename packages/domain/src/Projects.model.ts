import * as Domain from "@alchemy.run/domain";

import { EraseProject } from "./Project/EraseProject.rewrite.ts";
import { OwnerProjects } from "./Project/OwnerProjects.view.ts";
import { Project } from "./Project/Project.aggregate.ts";
import { ProjectErasure, ProjectErasureLive } from "./Project/ProjectErasure.policy.ts";

export class Projects extends Domain.Model("Projects", {
  aggregates: [Project],
  views: [OwnerProjects],
  policies: [ProjectErasure],
  rewrites: [EraseProject],
}) {}
export const Handlers = ProjectErasureLive;
