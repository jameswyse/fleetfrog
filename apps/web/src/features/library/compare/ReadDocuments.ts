import { Effect, Predicate, Schema } from "effect";
import { HttpClient } from "effect/http";
import { Command, Component, Query } from "effect/ui";

import { type ComparedMarkdown, compareMarkdown } from "../../markdown/compareMarkdown.ts";
import { readMarkdown } from "../../markdown/readMarkdown.ts";
import { readWholeText, TextNotEditable } from "../editing/readWholeText.ts";
import { prepareDocument, SavedDocument } from "../preview/markdown/prepareDocument.ts";
import { PreviewFile } from "../preview/previewFile.ts";
import { FileUnread } from "../preview/ReadText.ts";

export const ComparedSide = Schema.Struct({
  file: PreviewFile,
  files: Schema.Array(PreviewFile),
});

const sides = { before: ComparedSide, after: ComparedSide };

const Compared = Schema.declare(
  (value: unknown): value is ComparedMarkdown =>
    Predicate.hasProperty(value, "document") && Predicate.hasProperty(value, "earlierPictures"),
);

export const ComparedDocuments = Schema.Struct({
  before: SavedDocument,
  after: SavedDocument,
  compared: Compared,
});

export class ReadDocuments extends Query.Service<ReadDocuments>()("Library/comparedDocuments", {
  args: sides,
  success: ComparedDocuments,
  error: Schema.Union([FileUnread, TextNotEditable]),
  staleTime: "Infinity",
  idleTimeToLive: 0,
}) {
  static readonly layer = this.toLayer(
    Effect.map(HttpClient.HttpClient, (http) => {
      const read = ({ file, files }: typeof ComparedSide.Type) =>
        Effect.flatMap(readWholeText(http, file.address, file.size), (text) =>
          prepareDocument(text, file.path, files),
        );

      return (compared) =>
        Effect.map(
          Effect.all([read(compared.before), read(compared.after)], { concurrency: 2 }),
          ([before, after]) => {
            const later = readMarkdown(after.text, after.emoji);
            const earlier = readMarkdown(before.text, before.emoji, later.footnotes.length);

            return { before, after, compared: compareMarkdown(earlier, later) };
          },
        );
    }),
  );
}

export const refreshDocuments = Command.make(
  "Library/refreshComparedDocuments",
  { args: sides },
  (files) => ReadDocuments.invalidate(files).pipe(Effect.as(Component.noop)),
);
