import * as Domain from "@alchemy.run/domain";
import { Schema } from "effect";

export class RevisionConflict extends Domain.Rejection("RevisionConflict", {
  expected: Schema.Int,
  actual: Schema.Int,
}) {}
