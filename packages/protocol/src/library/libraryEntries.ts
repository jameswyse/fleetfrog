import { Schema } from "effect";

import { replyName } from "#replyName";

import { Count } from "../domain/count.ts";
import { ReportedOrigin, SessionSource } from "../domain/history.ts";
import { MachineId } from "../domain/machine.ts";
import { isStorableText } from "../domain/storableText.ts";
import { Id } from "../projects/projectFields.ts";
import { Checksum, LibraryKind } from "./libraryFiles.ts";
import {
  LibraryArchived,
  LibraryFilter,
  LibraryKindName,
  LibraryMatch,
  LibraryVersion,
  longestTitle,
} from "./libraryItem.ts";
import { PageEntries } from "./pageStorage.ts";

export const entriesPerPage = 100;
export const mostRecent = 100;
const longestList = 500;
const mostProjects = 2000;
const mostMachines = 256;

const Instant = Schema.String.check(Schema.makeFilter((value) => !Number.isNaN(Date.parse(value))));

const limit = Schema.optionalKey(
  Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: longestList })),
);

const chosen = <Item extends Schema.Top>(item: Item, most: number) =>
  Schema.optionalKey(Schema.NonEmptyArray(item).check(Schema.isMaxLength(most)));

export const LibraryPlace = Schema.Union([
  Schema.Struct({ folder: Id }),
  Schema.Struct({ project: Id }),
]);
export type LibraryPlace = typeof LibraryPlace.Type;

export const LibraryAuthor = Schema.Struct({
  client: Schema.NullOr(Id),
  clientLabel: Schema.optionalKey(Schema.NullOr(Schema.String)),
  source: Schema.NullOr(SessionSource),
  reportedOrigin: Schema.optionalKey(Schema.NullOr(ReportedOrigin)),
});
export type LibraryAuthor = typeof LibraryAuthor.Type;

export const LibraryMaker = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("person") }),
  Schema.Struct({
    kind: Schema.Literal("agent"),
    app: Schema.String,
    model: Schema.NullOr(Schema.String),
    confirmed: Schema.Boolean,
  }),
  Schema.Struct({ kind: Schema.Literal("client"), label: Schema.String }),
]);
export type LibraryMaker = typeof LibraryMaker.Type;

const change = {
  change: Id,
  at: Schema.String,
  note: Schema.NullOr(Schema.String),
  by: LibraryAuthor,
};

const contents = {
  version: LibraryVersion.fields.version,
  kind: LibraryKindName,
  size: Count,
  files: Count,
  missing: Schema.Boolean,
  saved: Schema.Struct(change),
};

export const EntryContents = Schema.Struct({
  ...contents,
  lead: Schema.NullOr(
    Schema.Struct({ path: Schema.String, size: Count, mediaType: Schema.String }),
  ),
  excerpt: Schema.NullOr(Schema.String),
  preview: Schema.Boolean,
});

export const LibraryEntry = Schema.Struct({
  id: Id,
  name: Schema.String,
  description: Schema.NullOr(Schema.String),
  icon: Schema.optionalKey(Schema.String),
  parent: Schema.NullOr(Id),
  project: Schema.NullOr(Id),
  path: Schema.Array(Schema.String),
  pinned: Schema.Boolean,
  createdAt: Schema.optionalKey(Schema.String),
  changedAt: Schema.String,
  opened: Schema.NullOr(
    Schema.Struct({ at: Schema.String, in: Schema.Literals(["dashboard", "chat"]) }),
  ),
  archived: Schema.optionalKey(LibraryArchived),
  folder: Schema.NullOr(
    Schema.Struct({
      keepTogether: Schema.Boolean,
      opensTo: Schema.NullOr(Id),
      files: Count,
      archived: Count,
    }),
  ),
  contents: Schema.NullOr(EntryContents),
  opens: Schema.optionalKey(Schema.Struct({ id: Id, name: Schema.String })),
});
export type LibraryEntry = typeof LibraryEntry.Type;

export const EntryCursor = Schema.Struct({
  rank: Schema.Int,
  key: Schema.Union([Schema.String.check(Schema.isMaxLength(1000)), Schema.Finite]),
  id: Id,
});
export type EntryCursor = typeof EntryCursor.Type;

export const EntrySort = Schema.Struct({
  by: Schema.Literals(["name", "changed", "size"]),
  descending: Schema.Boolean,
});
export type EntrySort = typeof EntrySort.Type;

const page = { after: Schema.optionalKey(EntryCursor), limit };

export const LibraryTreeRead = {
  Folder: Schema.Struct({
    in: Schema.optionalKey(LibraryPlace),
    sort: EntrySort,
    archived: Schema.optionalKey(Schema.Boolean),
    keptTogetherAsFiles: Schema.optionalKey(Schema.Literal(true)),
    ...page,
  }),
  Search: Schema.Struct({
    text: Schema.optionalKey(
      Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(longestTitle), isStorableText),
    ),
    in: Schema.optionalKey(LibraryPlace),
    projects: chosen(Schema.NullOr(Id), mostProjects),
    kinds: chosen(LibraryKind, LibraryKind.literals.length),
    authors: chosen(LibraryMaker, longestList),
    machines: chosen(Schema.NullOr(MachineId), mostMachines),
    folders: LibraryFilter.fields.folders,
    pinned: Schema.optionalKey(Schema.Boolean),
    archived: Schema.optionalKey(Schema.Boolean),
    from: Schema.optionalKey(Instant),
    to: Schema.optionalKey(Instant),
    sha256: Schema.optionalKey(Checksum),
    sort: Schema.optionalKey(EntrySort),
    ...page,
  }),
  Entry: Schema.Struct({ id: Id, version: Schema.optionalKey(LibraryVersion.fields.version) }),
  History: Schema.Struct({ id: Id, after: Schema.optionalKey(Count), limit }),
};
export type LibraryTreeRead = {
  [Name in keyof typeof LibraryTreeRead]: (typeof LibraryTreeRead)[Name]["Type"];
};

export const LibraryFolders = Schema.Array(
  Schema.Struct({
    id: Id,
    name: Schema.String,
    description: Schema.NullOr(Schema.String),
    parent: Schema.NullOr(Id),
    project: Schema.NullOr(Id),
    pinned: Schema.Boolean,
    keepTogether: Schema.Boolean,
    opensTo: Schema.NullOr(Id),
    archived: Schema.Boolean,
    files: Count,
    createdAt: LibraryEntry.fields.createdAt,
    changedAt: Schema.String,
  }),
);
export type LibraryFolders = typeof LibraryFolders.Type;

export const LibraryFolderPage = Schema.Struct({
  folder: Schema.NullOr(LibraryEntry),
  entries: Schema.Array(LibraryEntry),
  archived: Count,
  next: Schema.NullOr(EntryCursor),
});

export const LibraryRecent = Schema.Array(
  Schema.Struct({
    at: Schema.String,
    why: Schema.Literals(["saved", "opened", "shown"]),
    entries: Schema.NonEmptyArray(LibraryEntry),
  }),
);
export type LibraryRecent = typeof LibraryRecent.Type;

export const LibraryFound = Schema.Struct({
  entries: Schema.Array(
    Schema.Struct({
      ...LibraryEntry.fields,
      match: Schema.optionalKey(LibraryMatch),
    }),
  ),
  archived: Schema.optionalKey(Count),
  next: Schema.NullOr(EntryCursor),
});

export const LibraryOpened = Schema.Struct({
  entry: LibraryEntry,
  createdAt: Schema.String,
  trashedAt: Schema.NullOr(Schema.String),
  versions: Schema.Array(Schema.Struct(contents)),
  shown: Schema.NullOr(
    Schema.Struct({
      version: LibraryVersion.fields.version,
      files: Schema.Array(
        Schema.Struct({
          id: Schema.NullOr(Id),
          version: Schema.NullOr(LibraryVersion.fields.version),
          path: Schema.String,
          size: Count,
          mediaType: Schema.String,
          sha256: Schema.NullOr(Schema.String),
          missing: Schema.Boolean,
          deleted: Schema.Boolean,
        }),
      ),
      lead: Schema.NullOr(Schema.String),
      preview: Schema.Boolean,
    }),
  ),
  pageValues: Schema.optionalKey(PageEntries),
});
export type LibraryOpened = typeof LibraryOpened.Type;

export const LibraryHistory = Schema.Struct({
  changes: Schema.Array(
    Schema.Struct({
      ...change,
      order: Count,
      version: Schema.NullOr(LibraryVersion.fields.version),
      canUndo: Schema.Boolean,
      what: Schema.Array(
        Schema.Struct({
          id: Schema.NullOr(Id),
          name: Schema.String,
          did: Schema.Literals([
            "added",
            "updated",
            "removed",
            "restored",
            "moved",
            "renamed",
            "described",
            "pinned",
            "unpinned",
            "archived",
            "unarchived",
            "changed settings",
          ]),
          setting: Schema.optionalKey(replyName(Schema.Literals(["icon"]))),
          from: Schema.optionalKey(Schema.NullOr(Schema.String)),
          to: Schema.optionalKey(Schema.NullOr(Schema.String)),
        }),
      ),
    }),
  ),
  next: Schema.NullOr(Count),
});
export type LibraryHistory = typeof LibraryHistory.Type;
