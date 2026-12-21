import * as Domain from "@alchemy.run/domain";
import { Schema } from "effect";

export class ProjectMissing extends Domain.Rejection("ProjectMissing", {
  projectId: Schema.String,
}) {}
