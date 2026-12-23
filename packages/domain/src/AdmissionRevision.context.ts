import * as Domain from "@alchemy.run/domain";
import { Schema } from "effect";

export class AdmissionRevision extends Domain.RequestContext<AdmissionRevision>()(
  "Projects/AdmissionRevision",
  Schema.Int,
) {}
