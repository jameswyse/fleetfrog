import * as Domain from "@alchemy.run/domain";

import { Project } from "./Project.aggregate.ts";

export class EraseProject extends Domain.Rewrite("EraseProject", {
  of: Project,
  delete: true,
}) {}
