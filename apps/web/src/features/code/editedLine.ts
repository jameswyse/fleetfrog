import { Schema } from "effect";

export const EditedLine = Schema.Struct({
  kind: Schema.Literals(["same", "removed", "added", "skipped"]),
  text: Schema.String,
});
export type EditedLine = typeof EditedLine.Type;
