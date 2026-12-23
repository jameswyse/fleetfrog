import * as Domain from "@alchemy.run/domain";

import { Admission } from "../Admission.middleware.ts";
import { Address } from "./Project.id.ts";
import { ProjectMissing } from "./ProjectMissing.rejection.ts";
import { ProjectNotVisible } from "./ProjectNotVisible.rejection.ts";
import { Reference } from "./SavedProject.ts";

const fields = { ...Address, reference: Reference };
export class ReferenceAdded extends Domain.Event("ReferenceAdded", fields) {}
export class AddReference extends Domain.Command("AddReference", {
  middleware: [Admission],
  input: fields,
  events: [ReferenceAdded],
  rejects: [ProjectMissing, ProjectNotVisible],
}) {}
