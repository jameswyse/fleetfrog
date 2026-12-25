import { Effect, Record, Schema } from "effect";
import { HttpClient } from "effect/http";
import { Query } from "effect/ui";

import { addressUnder } from "@fleetfrog/protocol/library/libraryItem";
import { ShownFile } from "@fleetfrog/protocol/library/shownItem";

import { documentHeadings, DocumentHeading } from "../../../markdown/documentHeadings.ts";
import { readEmojiCodes } from "../../../markdown/emojiCodes.ts";
import { readMarkdown } from "../../../markdown/readMarkdown.ts";
import { walkMarkdown } from "../../../markdown/walkMarkdown.ts";
import { FileUnread, readShownText } from "../ReadText.ts";
import { measurePictures, PictureSize } from "./measurePictures.ts";
import { pictureBeside } from "./pictureBeside.ts";

const measuredPictures = 24;

export const SavedDocument = Schema.Struct({
  text: Schema.String,
  emoji: Schema.Record(Schema.String, Schema.String),
  headings: Schema.Array(DocumentHeading),
  pictures: Schema.Record(Schema.String, PictureSize),
});
export type SavedDocument = typeof SavedDocument.Type;

export class ReadDocument extends Query.Service<ReadDocument>()("Library/document", {
  args: {
    folder: Schema.String,
    path: Schema.String,
    size: Schema.Int,
    files: Schema.Array(ShownFile),
  },
  success: SavedDocument,
  error: FileUnread,
  staleTime: "Infinity",
  idleTimeToLive: 0,
}) {
  static readonly layer = this.toLayer(
    Effect.map(HttpClient.HttpClient, (http) =>
      Effect.fnUntraced(function* ({ folder, path, size, files }) {
        const text = yield* readShownText(http, addressUnder(folder, path), size);
        const { document } = readMarkdown(text);
        const addresses = new Set<string>();

        for (const node of walkMarkdown(document.blocks)) {
          const picture = node._tag === "Image" && pictureBeside(files, path, node.url);

          if (picture && addresses.size < measuredPictures) {
            addresses.add(addressUnder(folder, picture.path));
          }
        }

        const [emoji, pictures] = yield* Effect.all(
          [readEmojiCodes(text), measurePictures(addresses)],
          { concurrency: "unbounded" },
        );

        const shown = Record.isEmptyReadonlyRecord(emoji)
          ? document
          : readMarkdown(text, emoji).document;

        return { text, emoji, headings: documentHeadings(shown), pictures };
      }),
    ),
  );
}
