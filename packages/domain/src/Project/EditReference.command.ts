import * as Domain from "@alchemy.run/domain";
import { Schema } from "effect";

import { ProjectView } from "../ProjectView.middleware.ts";
import { DuplicateLink } from "./DuplicateLink.rejection.ts";
import { LinkMissing } from "./LinkMissing.rejection.ts";
import { Address } from "./Project.id.ts";
import { ProjectMissing } from "./ProjectMissing.rejection.ts";
import { ProjectNotVisible } from "./ProjectNotVisible.rejection.ts";
import { RevisionConflict } from "./RevisionConflict.rejection.ts";
import { Reference } from "./SavedProject.ts";

const fields = { ...Address, reference: Reference };
export class ReferenceEdited extends Domain.Event("ReferenceEdited", fields) {}
export class EditReference extends Domain.Command("EditReference", {
  middleware: [ProjectView],
  input: { ...fields, revision: Schema.Int },
  events: [ReferenceEdited],
  rejects: [ProjectMissing, LinkMissing, RevisionConflict, DuplicateLink, ProjectNotVisible],
}) {}
