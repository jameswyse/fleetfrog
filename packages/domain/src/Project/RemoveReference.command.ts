import * as Domain from "@alchemy.run/domain";
import { Schema } from "effect";

import { LinkMissing } from "./LinkMissing.rejection.ts";
import { Address } from "./Project.id.ts";
import { ProjectMissing } from "./ProjectMissing.rejection.ts";
import { RevisionConflict } from "./RevisionConflict.rejection.ts";

const fields = { ...Address, linkId: Schema.String };
export class ReferenceRemoved extends Domain.Event("ReferenceRemoved", fields) {}
export class RemoveReference extends Domain.Command("RemoveReference", {
  input: { ...fields, revision: Schema.Int },
  events: [ReferenceRemoved],
  rejects: [ProjectMissing, LinkMissing, RevisionConflict],
}) {}
