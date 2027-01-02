import { Schema } from "effect";

export const SavedSheet = Schema.Struct({
  name: Schema.String,
  rows: Schema.Array(Schema.Array(Schema.String)),
  columns: Schema.Int,
  cut: Schema.Boolean,
});
export type SavedSheet = typeof SavedSheet.Type;

export const SavedWorkbook = Schema.Struct({
  sheets: Schema.Array(SavedSheet),
  unlisted: Schema.Int,
});
export type SavedWorkbook = typeof SavedWorkbook.Type;
