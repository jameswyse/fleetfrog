import * as Domain from "@alchemy.run/domain";
import { Schema } from "effect";

import { Admission } from "../Admission.middleware.ts";
import { DuplicateLink } from "./DuplicateLink.rejection.ts";
import { LinkMissing } from "./LinkMissing.rejection.ts";
import { Address } from "./Project.id.ts";
import { ProjectMissing } from "./ProjectMissing.rejection.ts";
import { ProjectNotVisible } from "./ProjectNotVisible.rejection.ts";
import { RevisionConflict } from "./RevisionConflict.rejection.ts";
import { Repository } from "./SavedProject.ts";

const fields = { ...Address, link: Repository };
export class RepositoryCorrected extends Domain.Event("RepositoryCorrected", fields) {}
export class CorrectRepository extends Domain.Command("CorrectRepository", {
  middleware: [Admission],
  input: { ...fields, revision: Schema.Int },
  events: [RepositoryCorrected],
  rejects: [ProjectNotVisible, ProjectMissing, LinkMissing, RevisionConflict, DuplicateLink],
}) {}
