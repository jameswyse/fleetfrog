import { Schema } from "effect";

import { Count } from "./count.ts";
import { ReportedList, ReportedText } from "./reported.ts";

const place = { folder: Schema.String, path: Schema.String };

export const LibraryFolderRequest = Schema.TaggedUnion({
  List: { ...place, after: Count },
  Read: { ...place, offset: Count, stamp: Schema.optionalKey(Schema.String) },
});
export type LibraryFolderRequest = typeof LibraryFolderRequest.Type;

export const LibraryFolderProblem = Schema.Literals([
  "NotAllowed",
  "NotShared",
  "Missing",
  "Unreadable",
  "TooMany",
  "Changed",
  "Busy",
]);
export type LibraryFolderProblem = typeof LibraryFolderProblem.Type;

export const LibraryFolderEntry = Schema.Struct({
  name: ReportedText,
  size: Schema.NullOr(Count),
  modified: Schema.DateTimeUtc,
});
export type LibraryFolderEntry = typeof LibraryFolderEntry.Type;

export const libraryFolderPieceBytes = 256 * 1024;

export const LibraryFolderReply = Schema.TaggedUnion({
  Listed: { entries: ReportedList(LibraryFolderEntry, 500), next: Schema.NullOr(Count) },
  Read: {
    bytes: Schema.Uint8ArrayFromBase64,
    size: Count,
    modified: Schema.DateTimeUtc,
    stamp: Schema.String,
  },
  Failed: { problem: LibraryFolderProblem },
});
export type LibraryFolderReply = typeof LibraryFolderReply.Type;
