import { Schema } from "effect";

import { Count } from "../domain/count.ts";
import { SavedIcon } from "../domain/savedIcon.ts";
import { isStorableText } from "../domain/storableText.ts";
import { Id } from "../projects/projectFields.ts";
import { agentDetails } from "./libraryComments.ts";
import { LibraryPlace } from "./libraryEntries.ts";
import { FilePath, FileToSave, filesOf } from "./libraryFiles.ts";
import {
  LibraryArchiving,
  LibraryFileUnexpected,
  LibraryFull,
  LibraryItemMissing,
  LibraryReplacementRefused,
  LibraryUnavailable,
  LibraryUploadClosed,
  LibraryUploadDamaged,
  LibraryVersion,
  LibraryVersionOutOfDate,
  SimilarItem,
} from "./libraryItem.ts";
import { LibraryName } from "./libraryNames.ts";
import { PageChange } from "./pageStorage.ts";

export const longestDescription = 500;
export const longestNote = 500;
export const mostSteps = 5000;

const text = (limit: number) =>
  Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(limit), isStorableText);

const Description = text(longestDescription);
const Version = LibraryVersion.fields.version;

const written = {
  note: Schema.optionalKey(text(longestNote)),
  agreed: Schema.optionalKey(Schema.Boolean),
};

const NewFolder = {
  name: LibraryName,
  in: Schema.NullOr(LibraryPlace),
  description: Schema.optionalKey(Description),
};

export const SaveToLibrary = Schema.Struct({
  ...agentDetails,
  save: Id,
  into: Schema.optionalKey(
    Schema.Union([
      Schema.Struct({ folder: Id, version: Schema.optionalKey(Version) }),
      Schema.Struct({ project: Id }),
      Schema.Struct({ create: Schema.Struct(NewFolder) }),
    ]),
  ),
  files: filesOf(
    Schema.Struct({
      ...FileToSave.fields,
      replaces: Schema.optionalKey(Schema.Struct({ id: Id, version: Version })),
      description: Schema.optionalKey(Description),
    }),
  ),
  remove: Schema.optionalKey(Schema.NonEmptyArray(Id).check(Schema.isMaxLength(mostSteps))),
  keepTogether: Schema.optionalKey(Schema.Boolean),
  opensTo: Schema.optionalKey(Schema.NullOr(FilePath)),
  ...written,
});
export type SaveToLibrary = typeof SaveToLibrary.Type;

export const LibrarySaving = Schema.TaggedUnion({
  Uploading: {
    save: Id,
    address: Schema.String,
    expiresAt: Schema.String,
    waiting: Schema.Array(Schema.String),
    similar: Schema.optionalKey(Schema.NonEmptyArray(SimilarItem)),
  },
  Saved: {
    save: Id,
    folder: Schema.NullOr(Schema.Struct({ id: Id, version: Schema.NullOr(Version) })),
    files: Schema.Array(Schema.Struct({ id: Id, name: Schema.String, version: Version })),
  },
});
export type LibrarySaving = typeof LibrarySaving.Type;

export const OrganizeStep = Schema.TaggedUnion({
  CreateFolder: { id: Id, ...NewFolder, keepTogether: Schema.optionalKey(Schema.Boolean) },
  Move: { id: Id, to: Schema.NullOr(LibraryPlace) },
  Rename: { id: Id, name: LibraryName },
  Describe: { id: Id, description: Schema.NullOr(Description) },
  SetIcon: { id: Id, icon: SavedIcon },
  Pin: { id: Id, pinned: Schema.Boolean },
  SetFolder: {
    id: Id,
    keepTogether: Schema.optionalKey(Schema.Boolean),
    opensTo: Schema.optionalKey(Schema.NullOr(Id)),
  },
  SetPageValue: { id: Id, change: PageChange },
  Archive: {
    id: Id,
    reason: LibraryArchiving.fields.reason,
    replacement: LibraryArchiving.fields.replacement,
  },
  Unarchive: { id: Id, to: Schema.optionalKey(LibraryPlace) },
  Trash: { id: Id, version: Schema.optionalKey(Version) },
  Restore: {
    id: Id,
    version: Schema.optionalKey(Version),
    to: Schema.optionalKey(LibraryPlace),
  },
  RestoreVersion: { id: Id, version: Version, to: Schema.optionalKey(LibraryPlace) },
});
export type OrganizeStep = typeof OrganizeStep.Type;

export const OrganizeLibrary = Schema.Struct({
  change: Id,
  steps: Schema.NonEmptyArray(OrganizeStep).check(Schema.isMaxLength(mostSteps)),
  preview: Schema.optionalKey(Schema.Boolean),
  ...written,
});
export type OrganizeLibrary = typeof OrganizeLibrary.Type;

export const UndoInLibrary = Schema.Struct({
  change: Id,
  undo: Id,
  preview: Schema.optionalKey(Schema.Boolean),
  ...written,
});
export type UndoInLibrary = typeof UndoInLibrary.Type;

export const LibraryChanged = Schema.Struct({
  change: Id,
  preview: Schema.Boolean,
  results: Schema.Array(
    Schema.Struct({
      id: Id,
      name: Schema.String,
      files: Count,
      path: Schema.Array(Schema.String),
      newReaders: Schema.optionalKey(
        Schema.NonEmptyArray(Schema.Struct({ client: Id, label: Schema.NullOr(Schema.String) })),
      ),
    }),
  ),
});
export type LibraryChanged = typeof LibraryChanged.Type;

const Named = Schema.Struct({ id: Id, name: Schema.String });

const affected = {
  entries: Schema.NonEmptyArray(Schema.Struct({ ...Named.fields, id: Schema.NullOr(Id) })),
};

export const LibraryRefusal = Schema.TaggedUnion({
  ChangedSince: affected,
  DeletedSince: affected,
  FileNeedsFolder: {},
  FolderGone: { id: Id },
  InAnotherProject: {
    entries: Schema.NonEmptyArray(
      Schema.Struct({
        ...Named.fields,
        project: Schema.String,
        to: Schema.Struct({ folder: Id, path: Schema.Array(Schema.String) }),
      }),
    ),
  },
  InsideItself: { id: Id },
  KeptTogether: Named.fields,
  NameTaken: {
    ...Named.fields,
    folder: Schema.Boolean,
    version: Schema.NullOr(Version),
    description: Schema.NullOr(Schema.String),
  },
  NeedsAgreement: { to: Schema.Literals(["add a top-level folder", "keep a folder together"]) },
  NeedsPlace: {
    folders: Schema.Array(
      Schema.Struct({
        id: Id,
        path: Schema.Array(Schema.String),
        project: Schema.NullOr(Id),
        description: Schema.NullOr(Schema.String),
      }),
    ),
    similar: Schema.Array(SimilarItem),
  },
  NotFound: { id: Id },
  NotInThisState: { id: Id },
  OneFileOnly: { id: Id },
  OnlyVersion: { id: Id },
  OutOfDate: {
    files: Schema.NonEmptyArray(Schema.Struct({ ...Named.fields, version: Version })),
  },
  ProjectFolder: { id: Id },
  ReplacementRefused: { because: LibraryReplacementRefused.fields.because },
  UnknownIcon: { icon: Schema.String },
  ValuesFull: { id: Id },
});
export type LibraryRefusal = typeof LibraryRefusal.Type;

export class LibraryRefused extends Schema.TaggedError<
  LibraryRefused,
  { readonly brand: unique symbol }
>()("LibraryRefused", { reason: LibraryRefusal, step: Schema.optionalKey(Count) }) {}

export const LibraryUploadError = Schema.Union([
  LibraryFileUnexpected,
  LibraryFull,
  LibraryItemMissing,
  LibraryRefused,
  LibraryUnavailable,
  LibraryUploadClosed,
  LibraryUploadDamaged,
  LibraryVersionOutOfDate,
]);
export type LibraryUploadError = typeof LibraryUploadError.Type;
