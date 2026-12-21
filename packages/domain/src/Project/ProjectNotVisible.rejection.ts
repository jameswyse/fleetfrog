import * as Domain from "@alchemy.run/domain";
import { Schema } from "effect";

export class ProjectNotVisible extends Domain.Rejection("ProjectNotVisible", {
  projectId: Schema.String,
}) {}
