import { Effect, Record, Schema } from "effect";

import { documentHeadings, DocumentHeading } from "../../../markdown/documentHeadings.ts";
import { readEmojiCodes } from "../../../markdown/emojiCodes.ts";
import { readMarkdown } from "../../../markdown/readMarkdown.ts";
import { walkMarkdown } from "../../../markdown/walkMarkdown.ts";
import { PreviewFile } from "../previewFile.ts";
import { measurePictures, PictureSize } from "./measurePictures.ts";
import { pictureBeside } from "./pictureBeside.ts";

const measuredPictures = 24;

export const SavedDocument = Schema.Struct({
  text: Schema.String,
  emoji: Schema.Record(Schema.String, Schema.String),
  headings: Schema.Array(DocumentHeading),
  pictures: Schema.Record(Schema.String, PictureSize),
  files: Schema.Array(PreviewFile),
});
export type SavedDocument = typeof SavedDocument.Type;

export const prepareDocument = Effect.fnUntraced(function* (
  text: string,
  path: string,
  files: ReadonlyArray<PreviewFile>,
) {
  const { document } = readMarkdown(text);
  const beside = new Map<string, PreviewFile>();

  for (const node of walkMarkdown(document.blocks)) {
    const picture = node._tag === "Image" && pictureBeside(files, path, node.url);

    if (picture && beside.size < measuredPictures) {
      beside.set(picture.address, picture);
    }
  }

  const [emoji, pictures] = yield* Effect.all(
    [readEmojiCodes(text), measurePictures(beside.values())],
    {
      concurrency: "unbounded",
    },
  );

  const shown = Record.isEmptyReadonlyRecord(emoji) ? document : readMarkdown(text, emoji).document;

  return { text, emoji, headings: documentHeadings(shown), pictures, files };
});
