import * as Domain from "@alchemy.run/domain";
import { Schema } from "effect";

import { Address } from "./Project.id.ts";
import { ProjectMissing } from "./ProjectMissing.rejection.ts";
import { RevisionConflict } from "./RevisionConflict.rejection.ts";

const fields = { ...Address };
export class ProjectDeleted extends Domain.Event("ProjectDeleted", fields) {}
export class DeleteProject extends Domain.Command("DeleteProject", {
  input: { ...fields, revision: Schema.Int },
  events: [ProjectDeleted],
  rejects: [ProjectMissing, RevisionConflict],
}) {}
