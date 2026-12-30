import { Effect, Predicate, Schema } from "effect";

import { replyName } from "#replyName";

import { Count } from "../domain/count.ts";
import { ReportedOrigin, SessionSource } from "../domain/history.ts";
import { MachineId } from "../domain/machine.ts";
import { isStorableText } from "../domain/storableText.ts";
import { UploadedImage } from "../domain/uploadedImage.ts";
import { StorageAllowance } from "../domain/user.ts";
import { Id } from "../projects/projectFields.ts";
import { Checksum, FilePath, FilesToSave, LibraryFile, LibraryKind } from "./libraryFiles.ts";
import { PageEntries } from "./pageStorage.ts";

const text = (limit: number) =>
  Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(limit), isStorableText);

const largestVersion = 2 ** 31 - 1;
const Version = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: largestVersion }));
export const longestTitle = 240;
const Title = text(longestTitle);
export const longestReason = 240;
const Project = Schema.NullOr(Id);
export const longestFolder = 60;
export const LibraryFolder = text(longestFolder);
const Folder = Schema.NullOr(LibraryFolder);
const Instant = Schema.String.check(Schema.makeFilter((value) => !Number.isNaN(Date.parse(value))));

const chosen = <Item extends Schema.Top>(item: Item, most: number) =>
  Schema.optionalKey(Schema.NonEmptyArray(item).check(Schema.isMaxLength(most)));

const found = {
  text: Schema.optionalKey(text(longestTitle)),
  from: Schema.optionalKey(Instant),
  to: Schema.optionalKey(Instant),
  archived: Schema.optionalKey(Schema.Boolean),
};

export const LibraryFilter = Schema.Struct({
  ...found,
  projects: chosen(Project, 2000),
  machines: chosen(Schema.NullOr(MachineId), 256),
  kinds: chosen(LibraryKind, LibraryKind.literals.length),
  folders: chosen(Folder, 200),
  confirmed: Schema.optionalKey(Schema.Boolean),
  sha256: Schema.optionalKey(Checksum),
});
export type LibraryFilter = typeof LibraryFilter.Type;

export const LibrarySort = Schema.Struct({
  by: Schema.Literals(["saved", "title", "size", "files"]),
  descending: Schema.Boolean,
});
export type LibrarySort = typeof LibrarySort.Type;

export const LibraryCursor = Schema.Struct({
  key: Schema.Union([Schema.String.check(Schema.isMaxLength(longestTitle)), Count]),
  item: Id,
  section: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(longestFolder * 3))),
});

const continuesSort = Schema.makeFilter(
  ({ sort, after }: { sort: LibrarySort; after?: typeof LibraryCursor.Type }) =>
    after === undefined || Predicate.isString(after.key) === (sort.by === "title"),
);

export const itemsPerPage = 60;

export const LibrarySections = Schema.Literals(["pinned", "folder"]);
export type LibrarySections = typeof LibrarySections.Type;
const sections = Schema.optionalKey(LibrarySections);

export const LibraryRead = {
  Items: Schema.Struct({
    ...LibraryFilter.fields,
    sort: LibrarySort,
    sections,
    after: Schema.optionalKey(LibraryCursor),
    limit: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: itemsPerPage })),
    ),
  }).check(continuesSort),
  Counts: Schema.Struct(found),
  Item: Schema.Struct({ item: Id, version: Schema.optionalKey(Version) }),
  File: Schema.Struct({
    item: Id,
    version: Version,
    path: FilePath,
    offset: Schema.optionalKey(Count),
  }),
  Neighbours: Schema.Struct({ ...LibraryFilter.fields, sort: LibrarySort, sections, item: Id }),
};
export type LibraryRead = {
  [Name in keyof typeof LibraryRead]: (typeof LibraryRead)[Name]["Type"];
};

const Result = Schema.Struct({ record: Id, title: Schema.String, confirmed: Schema.Boolean });

export const LibraryDecision = Schema.Struct({
  record: Id,
  title: Schema.String,
  version: Version,
});

const noneFromOlderHubs = <Item extends Schema.Top>(item: Item) =>
  Schema.Array(item).pipe(Schema.withDecodingDefaultKey(Effect.succeed([])));

export const LibraryArchived = Schema.Struct({
  at: Schema.String,
  reason: Schema.NullOr(Schema.String),
  replacement: Schema.NullOr(Schema.Struct({ item: Id, title: Title, archived: Schema.Boolean })),
});
export type LibraryArchived = typeof LibraryArchived.Type;

export const LibraryMatch = Schema.Struct({
  version: Version,
  path: Schema.String,
  line: Schema.NullOr(Schema.String),
});
export type LibraryMatch = typeof LibraryMatch.Type;

export const LibraryKindName = replyName(LibraryKind);

const savedVersion = {
  version: Version,
  kind: LibraryKindName,
  savedAt: Schema.String,
  savedBy: Schema.NullOr(Id),
  savedByLabel: Schema.optionalKey(Schema.NullOr(Schema.String)),
  source: Schema.NullOr(SessionSource),
  reportedOrigin: Schema.optionalKey(Schema.NullOr(ReportedOrigin)),
  size: Count,
  files: Count,
  filesMissing: Schema.Boolean,
};

const placed = {
  folder: Folder.pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  pinned: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
};

export const LibraryListing = Schema.Struct({
  item: Id,
  title: Title,
  project: Project,
  ...placed,
  ...savedVersion,
  lead: LibraryFile,
  excerpt: Schema.NullOr(Schema.String),
  preview: Schema.Boolean,
  results: Schema.Array(
    Schema.Struct({ ...Result.fields, version: Version, filesMissing: Schema.Boolean }),
  ),
  decisions: noneFromOlderHubs(LibraryDecision),
  archived: Schema.optionalKey(LibraryArchived),
  match: Schema.optionalKey(LibraryMatch),
});
export type LibraryListing = typeof LibraryListing.Type;

export const LibraryPage = Schema.Struct({
  items: Schema.Array(LibraryListing),
  next: Schema.NullOr(LibraryCursor),
  archived: Schema.optionalKey(Count),
});

export const LibraryCounts = Schema.Array(
  Schema.Struct({
    kind: LibraryKindName,
    project: Project,
    folder: placed.folder,
    machine: Schema.NullOr(Schema.String),
    items: Count,
    latest: Schema.optionalKey(Schema.String),
  }),
);

const SavedVersion = Schema.Struct({
  ...savedVersion,
  results: Schema.Array(Result),
});

export const LibraryItem = Schema.Struct({
  pageStorage: Schema.optionalKey(PageEntries),
  item: Id,
  title: Title,
  project: Project,
  ...placed,
  createdAt: Schema.String,
  size: Count,
  trashedAt: Schema.NullOr(Schema.String),
  lastVersion: Schema.optionalKey(Version),
  versions: Schema.NonEmptyArray(SavedVersion),
  trashedVersion: Schema.optionalKey(SavedVersion),
  archived: Schema.optionalKey(
    Schema.Struct({
      ...LibraryArchived.fields,
      by: Schema.NullOr(Schema.Struct({ label: Schema.NullOr(Schema.String) })),
      source: Schema.NullOr(SessionSource),
      reportedOrigin: Schema.optionalKey(Schema.NullOr(ReportedOrigin)),
    }),
  ),
  decisions: noneFromOlderHubs(
    Schema.Struct({
      ...LibraryDecision.fields,
      project: Id,
      explanation: Schema.NullOr(Schema.String),
    }),
  ),
  shown: Schema.Struct({
    version: Version,
    lead: LibraryFile,
    files: Schema.NonEmptyArray(
      Schema.Struct({ ...LibraryFile.fields, sha256: Schema.String, missing: Schema.Boolean }),
    ),
    preview: Schema.Boolean,
  }),
});
export type LibraryItem = typeof LibraryItem.Type;

export const LibraryNeighbours = Schema.Struct({
  previous: Schema.NullOr(Id),
  next: Schema.NullOr(Id),
  position: Schema.NullOr(Count),
  total: Count,
});

export const LibrarySave = Schema.Struct({
  save: Id,
  to: Schema.TaggedUnion({
    New: { title: Title, project: Project, folder: Schema.optionalKey(LibraryFolder) },
    Version: { item: Id, expectedVersion: Version, title: Schema.optionalKey(Title) },
  }),
  kind: Schema.optionalKey(LibraryKind),
  files: FilesToSave,
});
export type LibrarySave = typeof LibrarySave.Type;

export const SimilarItem = Schema.Struct({
  item: Id,
  title: Title,
  version: Version,
  savedAt: Schema.String,
});

export const LibrarySaveProgress = Schema.TaggedUnion({
  Uploading: {
    save: Id,
    item: Id,
    similar: Schema.optionalKey(Schema.NonEmptyArray(SimilarItem)),
    folders: Schema.optionalKey(Schema.NonEmptyArray(LibraryFolder)),
    address: Schema.String,
    expiresAt: Schema.String,
    waiting: Schema.Array(LibraryFile.fields.path),
  },
  Saved: { save: Id, item: Id, version: Version },
});
export type LibrarySaveProgress = typeof LibrarySaveProgress.Type;

export const LibrarySaveReceipt = Schema.Struct({
  item: Id,
  save: Id,
  status: Schema.Literals(["SavingToLibrary", "SavedToLibrary"]),
});

export const LibraryFileContent = Schema.TaggedUnion({
  Text: { text: Schema.String, next: Schema.NullOr(Count) },
  Image: UploadedImage.fields,
});

export const LibraryDownload = Schema.Struct({
  address: Schema.String,
  expiresAt: Schema.String,
});

export const LibraryFolderRename = Schema.Struct({
  project: Id,
  folder: LibraryFolder,
  name: LibraryFolder,
});

export class LibraryFolderMissing extends Schema.TaggedError<
  LibraryFolderMissing,
  { readonly brand: unique symbol }
>()("LibraryFolderMissing", {}) {}
export class LibraryFolderTaken extends Schema.TaggedError<
  LibraryFolderTaken,
  { readonly brand: unique symbol }
>()("LibraryFolderTaken", {}) {}

export const LibraryEdit = Schema.Struct({
  item: Id,
  title: Schema.optionalKey(Title),
  project: Schema.optionalKey(Project),
  folder: Schema.optionalKey(Folder),
  pinned: Schema.optionalKey(Schema.Boolean),
});

export const LibraryArchiving = Schema.Struct({
  item: Id,
  reason: Schema.optionalKey(text(longestReason)),
  replacement: Schema.optionalKey(Id),
}).check(
  Schema.makeFilter(({ item, replacement }) => item !== replacement, {
    expected: "a replacement that is another item",
  }),
);
export type LibraryArchiving = typeof LibraryArchiving.Type;

export const LibraryArchiveReceipt = Schema.Struct({
  item: Id,
  archive: Id,
  status: Schema.Literal("ArchivedInLibrary"),
});

export const LibraryVersion = Schema.Struct({ item: Id, version: Version });
export type LibraryVersion = typeof LibraryVersion.Type;

export const LibraryTarget = Schema.Struct({ item: Id, version: Schema.NullOr(Version) });
export type LibraryTarget = typeof LibraryTarget.Type;

export const maximumPreviewBytes = 128 * 1024;
export const LibraryPreview = Schema.Struct({ ...LibraryVersion.fields, image: UploadedImage });

export const LibraryTrash = Schema.Array(
  Schema.Struct({
    ...LibraryTarget.fields,
    title: Title,
    kind: LibraryKindName,
    project: Project,
    size: Count,
    versions: Count,
    trashedAt: Schema.String,
    erasedAfter: Schema.String,
  }),
);

export const MissingLibraryFiles = Schema.Array(
  Schema.Struct({
    item: Id,
    title: Title,
    version: Version,
    paths: Schema.NonEmptyArray(LibraryFile.fields.path),
  }),
);

export const maximumFileBytes = {
  default: 2_000_000_000,
  lowest: 1_000_000,
  highest: 1_000_000_000_000,
};

export const LibrarySettings = Schema.Struct({
  maximumFileBytes: Schema.Int.check(
    Schema.isBetween({ minimum: maximumFileBytes.lowest, maximum: maximumFileBytes.highest }),
  ),
});
export type LibrarySettings = typeof LibrarySettings.Type;

export const defaultLibrarySettings: LibrarySettings = {
  maximumFileBytes: maximumFileBytes.default,
};

export const FilesUnavailable = Schema.Literals([
  "NotFound",
  "AnotherLibrary",
  "NotResponding",
  "Unreadable",
]);
export type FilesUnavailable = typeof FilesUnavailable.Type;

export const LibraryStatus = Schema.Struct({
  unavailable: Schema.NullOr(FilesUnavailable),
  ...LibrarySettings.fields,
});

export const LibraryStorageUsage = Schema.Struct({
  used: Count,
  storageAllowanceBytes: StorageAllowance,
});

export const LibraryUsage = Schema.Struct({
  ...LibraryStatus.fields,
  used: Count,
  free: Schema.NullOr(Count),
});

export class LibraryItemMissing extends Schema.TaggedError<
  LibraryItemMissing,
  { readonly brand: unique symbol }
>()("LibraryItemMissing", { archived: Schema.optionalKey(Schema.Literal(true)) }) {}

export class LibraryItemArchived extends Schema.TaggedError<
  LibraryItemArchived,
  { readonly brand: unique symbol }
>()("LibraryItemArchived", {}) {}

export class LibraryReplacementRefused extends Schema.TaggedError<
  LibraryReplacementRefused,
  { readonly brand: unique symbol }
>()("LibraryReplacementRefused", { because: Schema.Literals(["Missing", "Archived"]) }) {}

export class LibraryFolderNeedsProject extends Schema.TaggedError<
  LibraryFolderNeedsProject,
  { readonly brand: unique symbol }
>()("LibraryFolderNeedsProject", {}) {}

export class LibraryVersionMissing extends Schema.TaggedError<
  LibraryVersionMissing,
  { readonly brand: unique symbol }
>()("LibraryVersionMissing", {}) {}

export class LibraryFileMissing extends Schema.TaggedError<
  LibraryFileMissing,
  { readonly brand: unique symbol }
>()("LibraryFileMissing", {}) {}

export class LibraryVersionOutOfDate extends Schema.TaggedError<
  LibraryVersionOutOfDate,
  { readonly brand: unique symbol }
>()("LibraryVersionOutOfDate", { latest: Version }) {}

export class LibraryOnlyVersion extends Schema.TaggedError<
  LibraryOnlyVersion,
  { readonly brand: unique symbol }
>()("LibraryOnlyVersion", {}) {}

export class LibraryPreviewRefused extends Schema.TaggedError<
  LibraryPreviewRefused,
  { readonly brand: unique symbol }
>()("LibraryPreviewRefused", {}) {}

export class LibraryFileTooLarge extends Schema.TaggedError<
  LibraryFileTooLarge,
  { readonly brand: unique symbol }
>()("LibraryFileTooLarge", { path: LibraryFile.fields.path, size: Count, limit: Count }) {}

export class LibraryChecksumNeeded extends Schema.TaggedError<
  LibraryChecksumNeeded,
  { readonly brand: unique symbol }
>()("LibraryChecksumNeeded", { path: LibraryFile.fields.path }) {}

export class LibraryAllowanceExceeded extends Schema.TaggedError<
  LibraryAllowanceExceeded,
  { readonly brand: unique symbol }
>()("LibraryAllowanceExceeded", {}) {}

export class LibraryFull extends Schema.TaggedError<
  LibraryFull,
  { readonly brand: unique symbol }
>()("LibraryFull", {}) {}

export class LibraryUnavailable extends Schema.TaggedError<
  LibraryUnavailable,
  { readonly brand: unique symbol }
>()("LibraryUnavailable", { reason: FilesUnavailable }) {}

export class LibraryUploadClosed extends Schema.TaggedError<
  LibraryUploadClosed,
  { readonly brand: unique symbol }
>()("LibraryUploadClosed", {}) {}

export class LibraryUploadDamaged extends Schema.TaggedError<
  LibraryUploadDamaged,
  { readonly brand: unique symbol }
>()("LibraryUploadDamaged", { path: LibraryFile.fields.path }) {}

export class LibraryFileUnexpected extends Schema.TaggedError<
  LibraryFileUnexpected,
  { readonly brand: unique symbol }
>()("LibraryFileUnexpected", {}) {}

export const LibraryUploadError = Schema.Union([
  LibraryFileUnexpected,
  LibraryFull,
  LibraryItemMissing,
  LibraryUnavailable,
  LibraryUploadClosed,
  LibraryUploadDamaged,
  LibraryVersionOutOfDate,
]);
export type LibraryUploadError = typeof LibraryUploadError.Type;

export const libraryFilesPath = "/library-files";
export const resumableFileBytes = 8 * 1024 * 1024;
export const libraryUploadsPath = "/library-uploads";
export const libraryDownloadsPath = "/library-downloads";
export const libraryPreviewsPath = "/library-previews";

export const addressUnder = (folder: string, path: string) =>
  `${folder}/${path.split("/").map(encodeURIComponent).join("/")}`;

export const libraryFolderAddress = (item: string, version: number) =>
  `${libraryFilesPath}/${item}/${version}`;

export const libraryFileAddress = (item: string, version: number, path: string) =>
  addressUnder(libraryFolderAddress(item, version), path);

export const libraryPreviewAddress = (item: string, version: number) =>
  `${libraryPreviewsPath}/${item}/${version}`;
