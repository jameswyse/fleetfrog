import { Schema, Struct } from "effect";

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
