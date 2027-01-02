import { Schema } from "effect";
import { Markdown } from "effect/ui/html";

export const SavedPicture = Schema.Struct({
  source: Schema.String,
  width: Schema.Finite,
  height: Schema.Finite,
});
export type SavedPicture = typeof SavedPicture.Type;

export const SavedWordDocument = Schema.Struct({
  blocks: Schema.Array(Markdown.Block),
  pictures: Schema.Record(Schema.String, SavedPicture),
  cut: Schema.Boolean,
});
export type SavedWordDocument = typeof SavedWordDocument.Type;
