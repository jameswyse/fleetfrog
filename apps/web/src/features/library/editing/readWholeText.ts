import { Effect, Schema } from "effect";
import { HttpClient } from "effect/http";

import { FileUnread, shownTextBytes } from "../preview/ReadText.ts";

import type { LibraryFile } from "@fleetfrog/protocol/library/libraryFiles";

export class TextNotEditable extends Schema.TaggedError<
  TextNotEditable,
  { readonly brand: unique symbol }
>()("TextNotEditable", {
  reason: Schema.Literals(["TooLong", "NotText", "Gone", "OthersMissing"]),
}) {}

const editableTypes = new Set(["text/markdown", "text/plain"]);

type SavedFile = Pick<LibraryFile, "mediaType" | "size"> & { readonly missing: boolean };

export const isText = ({ mediaType, missing }: SavedFile) =>
  editableTypes.has(mediaType) && !missing;

export const isEditable = (file: SavedFile) => isText(file) && file.size <= shownTextBytes;

const strictly = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export const readWholeText = Effect.fnUntraced(function* (
  http: HttpClient.HttpClient,
  address: string,
  size: number,
) {
  if (size > shownTextBytes) {
    return yield* new TextNotEditable({ reason: "TooLong" });
  }

  const bytes = yield* HttpClient.filterStatusOk(http)
    .get(address)
    .pipe(
      Effect.flatMap((response) => response.arrayBuffer),
      Effect.timeout("30 seconds"),
      Effect.mapError((cause) => new FileUnread({ cause })),
    );

  return yield* Effect.try({
    try: () => strictly.decode(bytes),
    catch: () => new TextNotEditable({ reason: "NotText" }),
  });
});
