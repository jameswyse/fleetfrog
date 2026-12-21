import * as Domain from "@alchemy.run/domain";
import { Schema } from "effect";

import { Address } from "./Project.id.ts";
import { ProjectMissing } from "./ProjectMissing.rejection.ts";

const fields = { ...Address, name: Schema.String };
export class ProjectCreated extends Domain.Event("ProjectCreated", fields) {}
export class CreateProject extends Domain.Command("CreateProject", {
  input: fields,
  events: [ProjectCreated],
  rejects: [ProjectMissing],
}) {}
