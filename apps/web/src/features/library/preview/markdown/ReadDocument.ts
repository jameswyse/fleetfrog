import { Effect, Schema } from "effect";
import { HttpClient } from "effect/http";
import { Query } from "effect/ui";

import { PreviewFile } from "../previewFile.ts";
import { FileUnread, readShownText } from "../ReadText.ts";
import { prepareDocument, SavedDocument } from "./prepareDocument.ts";

export class ReadDocument extends Query.Service<ReadDocument>()("Library/document", {
  args: { file: PreviewFile, files: Schema.Array(PreviewFile) },
  success: SavedDocument,
  error: FileUnread,
  staleTime: "Infinity",
  idleTimeToLive: 0,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      HttpClient.HttpClient,
      (http) =>
        ({ file, files }) =>
          readShownText(http, file.address, file.size).pipe(
            Effect.flatMap((text) => prepareDocument(text, file.path, files)),
          ),
    ),
  );
}
