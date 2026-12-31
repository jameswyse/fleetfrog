import { Schema } from "effect";

import { Count } from "./count.ts";
import { ReportedList, ReportedText } from "./reported.ts";

const AddedFolder = Schema.Struct({ path: Schema.NonEmptyString, repository: Schema.Boolean });

export const T3ProjectChange = Schema.Struct({
  id: Schema.NonEmptyString,
  project: Schema.TaggedUnion({
    New: { id: Schema.NonEmptyString, title: Schema.NonEmptyString, folder: AddedFolder },
    Existing: { id: Schema.NonEmptyString, folder: Schema.NonEmptyString },
  }),
  title: Schema.NullOr(Schema.NonEmptyString),
  icon: Schema.NullOr(
    Schema.TaggedUnion({
      Lucide: { name: Schema.NonEmptyString, color: Schema.NonEmptyString },
      Picture: { png: Schema.NonEmptyString },
    }),
  ),
  folders: Schema.Array(AddedFolder),
  restore: Schema.Boolean,
  archive: Schema.Array(Schema.NonEmptyString),
});
export type T3ProjectChange = typeof T3ProjectChange.Type;

export const T3ProjectsRequest = Schema.TaggedUnion({
  Read: { folders: Schema.Array(Schema.NonEmptyString) },
  Change: { changes: Schema.NonEmptyArray(T3ProjectChange) },
});
export type T3ProjectsRequest = typeof T3ProjectsRequest.Type;

const T3ProjectFolder = Schema.Struct({
  path: ReportedText,
  requestedPath: Schema.NullOr(ReportedText),
});

export const T3Project = Schema.Struct({
  id: ReportedText,
  title: ReportedText,
  folder: T3ProjectFolder,
  addedFolders: ReportedList(T3ProjectFolder),
  icon: Schema.NullOr(
    Schema.TaggedUnion({
      Lucide: { name: ReportedText, color: ReportedText },
      Picture: { hash: ReportedText },
      Other: { description: ReportedText },
    }),
  ),
  archived: Schema.Boolean,
  unfinished: Schema.Boolean,
  ownSettings: Schema.NullOr(
    Schema.Struct({
      scripts: ReportedList(ReportedText),
      defaultModel: Schema.Boolean,
      newThreads: Schema.Boolean,
      others: Count,
    }),
  ),
});
export type T3Project = typeof T3Project.Type;

export const T3ChangeResult = Schema.Struct({
  id: ReportedText,
  problem: Schema.NullOr(
    Schema.TaggedUnion({
      ProjectChanged: {},
      FolderUnavailable: { path: ReportedText },
      InvalidPicture: {},
      PictureNotSaved: {},
      Refused: { detail: Schema.NullOr(ReportedText) },
    }),
  ),
  leftovers: ReportedList(
    Schema.Struct({
      id: ReportedText,
      outcome: Schema.Literals(["Archived", "Unfinished", "ProjectChanged", "Refused"]),
    }),
  ),
});
export type T3ChangeResult = typeof T3ChangeResult.Type;

export const T3Unavailable = Schema.Literals([
  "NotAllowed",
  "NotInstalled",
  "NotRunning",
  "NoLocalAddress",
  "Unrecognised",
  "VersionMismatch",
  "TooLarge",
  "TooSlow",
  "Failed",
]);
export type T3Unavailable = typeof T3Unavailable.Type;

export const T3ProjectsReply = Schema.TaggedUnion({
  Projects: { projects: ReportedList(T3Project) },
  Changed: { results: ReportedList(T3ChangeResult), stopped: Schema.NullOr(T3Unavailable) },
  Unavailable: { reason: T3Unavailable },
});
export type T3ProjectsReply = typeof T3ProjectsReply.Type;
