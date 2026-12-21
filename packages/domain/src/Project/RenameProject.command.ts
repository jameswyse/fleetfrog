import * as Domain from "@alchemy.run/domain";
import { Schema } from "effect";

import { Address } from "./Project.id.ts";
import { ProjectMissing } from "./ProjectMissing.rejection.ts";
import { RevisionConflict } from "./RevisionConflict.rejection.ts";

const fields = { ...Address, name: Schema.String };
export class ProjectRenamed extends Domain.Event("ProjectRenamed", fields) {}
export class RenameProject extends Domain.Command("RenameProject", {
  input: { ...fields, revision: Schema.Int },
  events: [ProjectRenamed],
  rejects: [ProjectMissing, RevisionConflict],
}) {}
