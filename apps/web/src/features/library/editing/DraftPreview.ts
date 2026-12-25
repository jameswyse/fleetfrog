import { Schema } from "effect";
import { Query } from "effect/ui";

import { prepareDocument, SavedDocument } from "../preview/markdown/prepareDocument.ts";
import { PreviewFile } from "../preview/previewFile.ts";

export class DraftPreview extends Query.Service<DraftPreview>()("Library/draftPreview", {
  args: { text: Schema.String, path: Schema.String, files: Schema.Array(PreviewFile) },
  success: SavedDocument,
  staleTime: "Infinity",
  idleTimeToLive: 0,
}) {
  static readonly layer = this.toLayer(({ text, path, files }) =>
    prepareDocument(text, path, files),
  );
}
