import * as Domain from "@alchemy.run/domain";
import { Schema } from "effect";

import { Admission } from "../Admission.middleware.ts";
import { DuplicateLink } from "./DuplicateLink.rejection.ts";
import { LinkMissing } from "./LinkMissing.rejection.ts";
import { Address } from "./Project.id.ts";
import { ProjectMissing } from "./ProjectMissing.rejection.ts";
import { ProjectNotVisible } from "./ProjectNotVisible.rejection.ts";
import { RevisionConflict } from "./RevisionConflict.rejection.ts";

const fields = { ...Address, linkIds: Schema.Array(Schema.String) };
export class ServicesOrdered extends Domain.Event("ServicesOrdered", fields) {}
export class OrderServices extends Domain.Command("OrderServices", {
  middleware: [Admission],
  input: { ...fields, revision: Schema.Int },
  events: [ServicesOrdered],
  rejects: [ProjectNotVisible, ProjectMissing, LinkMissing, DuplicateLink, RevisionConflict],
}) {}
