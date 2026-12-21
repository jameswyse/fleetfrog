import * as Domain from "@alchemy.run/domain";
import { Schema } from "effect";

export class ProjectVisible extends Domain.RequestContext<ProjectVisible>()(
  "Projects/ProjectVisible",
  Schema.Boolean,
) {}
