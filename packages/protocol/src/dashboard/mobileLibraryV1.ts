import { Schema, Struct } from "effect";

import { OrganizeLibrary, OrganizeStep, UndoInLibrary } from "../library/libraryChanges.ts";
import { CommentOnLibrary, LibraryComment } from "../library/libraryComments.ts";
import {
  EntryContents,
  LibraryEntry,
  LibraryOpened,
  LibraryRecent,
} from "../library/libraryEntries.ts";

const folder = LibraryEntry.fields.folder.members[0];
const opened = LibraryOpened.fields.shown.members[0];
const file = opened.fields.files.value;

const row = Schema.Struct({
  ...Struct.pick(LibraryEntry.fields, [
    "id",
    "name",
    "description",
    "parent",
    "project",
    "path",
    "pinned",
    "changedAt",
    "archived",
  ]),
  folder: Schema.NullOr(
    Schema.Struct(Struct.pick(folder.fields, ["keepTogether", "opensTo", "files"])),
  ),
  contents: Schema.NullOr(
    Schema.Struct({
      ...Struct.pick(EntryContents.fields, ["version", "kind", "size", "files", "missing", "lead"]),
      savedAt: EntryContents.fields.saved.fields.at,
    }),
  ),
  icon: LibraryEntry.fields.icon,
  iconUrl: Schema.optionalKey(Schema.String),
  previewUrl: Schema.NullOr(Schema.String),
});

export const MobileLibraryPageV1 = Schema.Struct({
  rows: Schema.Array(row),
  next: Schema.NullOr(Schema.String),
});

export const MobileLibraryRecentV1 = Schema.Struct({
  rows: Schema.Array(
    Schema.Struct({
      ...LibraryRecent.value.fields,
      entries: Schema.NonEmptyArray(row),
    }),
  ),
});

export const MobileLibraryItemV1 = Schema.Struct({
  entry: row,
  version: Schema.NullOr(opened.fields.version),
  lead: opened.fields.lead,
  files: Schema.Array(
    Schema.Struct({
      ...file.fields,
      url: Schema.NullOr(Schema.String),
    }),
  ),
});

export const MobileLibraryItemUnavailableV1 = Schema.Struct({
  reason: Schema.Literal("LibraryItemUnavailable"),
});

export const MobileLibraryVersionsV1 = Schema.Struct({
  rows: Schema.Array(
    Schema.Struct({
      ...Struct.pick(EntryContents.fields, ["version", "kind", "size", "files", "missing"]),
      savedAt: EntryContents.fields.saved.fields.at,
      note: EntryContents.fields.saved.fields.note,
      by: Schema.NullOr(Schema.String),
    }),
  ),
  next: Schema.NullOr(Schema.String),
});

export const MobileLibraryCommentsV1 = Schema.Struct({
  rows: Schema.Array(
    Schema.Struct({
      ...Struct.pick(LibraryComment.fields, [
        "id",
        "version",
        "text",
        "at",
        "editedAt",
        "resolvedAt",
      ]),
      by: Schema.NullOr(Schema.String),
    }),
  ),
});

const added = CommentOnLibrary.members[0].fields;

export const AddMobileLibraryCommentV1 = Schema.Struct({
  comment: added.id,
  ...Struct.pick(added, ["text", "version"]),
});

export const ResolveMobileLibraryCommentV1 = Schema.Struct({ resolved: Schema.Boolean });

const { Pin, Rename, Describe, Move, Archive, Unarchive, Trash } = OrganizeStep.cases;
const mostSteps = 100;

export const MobileLibraryStepV1 = Schema.Union([
  Pin,
  Schema.Struct({ ...Rename.fields, was: LibraryEntry.fields.name }),
  Schema.Struct({ ...Describe.fields, was: LibraryEntry.fields.description }),
  Schema.Struct({ ...Move.fields, was: LibraryEntry.fields.parent }),
  Archive,
  Unarchive,
  Schema.Struct(Struct.omit(Trash.fields, ["version"])),
]);
export type MobileLibraryStepV1 = typeof MobileLibraryStepV1.Type;

const accepted = Schema.optionalKey(Schema.Array(LibraryEntry.fields.id));

export const ChangeMobileLibraryV1 = Schema.Struct({
  change: OrganizeLibrary.fields.change,
  steps: Schema.NonEmptyArray(MobileLibraryStepV1).check(Schema.isMaxLength(mostSteps)),
  accepted,
});
export type ChangeMobileLibraryV1 = typeof ChangeMobileLibraryV1.Type;

export const UndoMobileLibraryV1 = Schema.Struct({
  ...Struct.pick(UndoInLibrary.fields, ["change", "undo"]),
  accepted,
});
export type UndoMobileLibraryV1 = typeof UndoMobileLibraryV1.Type;

export const MobileLibraryChangedV1 = Schema.Struct({
  change: LibraryEntry.fields.id,
  items: Schema.Array(Schema.Struct(Struct.pick(LibraryEntry.fields, ["id", "name", "path"]))),
});
