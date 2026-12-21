import * as Domain from "@alchemy.run/domain";
import { Schema } from "effect";

import { LinkMissing } from "./LinkMissing.rejection.ts";
import { Address } from "./Project.id.ts";
import { ProjectMissing } from "./ProjectMissing.rejection.ts";
import { RevisionConflict } from "./RevisionConflict.rejection.ts";

const fields = { ...Address, linkId: Schema.String };
export class RepositoryUnlinked extends Domain.Event("RepositoryUnlinked", fields) {}
export class UnlinkRepository extends Domain.Command("UnlinkRepository", {
  input: { ...fields, revision: Schema.Int },
  events: [RepositoryUnlinked],
  rejects: [ProjectMissing, LinkMissing, RevisionConflict],
}) {}
