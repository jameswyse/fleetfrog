import { RpcMiddleware } from "effect/rpc";

import type { ProjectVisible } from "./ProjectVisible.context.ts";

export class ProjectView extends RpcMiddleware.Service<ProjectView, { provides: ProjectVisible }>()(
  "Projects/ProjectView",
) {}
