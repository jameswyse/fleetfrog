import { DateTime, Effect, Predicate, Schema, SchemaIssue, Struct } from "effect";

import { wholeDays } from "@fleetfrog/protocol/domain/calendarDay";
import { ProjectId } from "@fleetfrog/protocol/domain/history";
import { FilesToSave, isInGitFolder, LibraryKind } from "@fleetfrog/protocol/library/libraryFiles";
import {
  addressUnder,
  LibraryArchiving,
  LibraryEdit,
  LibraryFileMissing,
  LibraryFolder,
  LibraryFolderPath,
  LibraryRead,
  LibrarySave,
  LibraryVersion,
  type LibraryArchived,
  type LibraryItem,
  type LibraryListing,
  type LibrarySaveProgress,
  type LibrarySaveReceipt,
} from "@fleetfrog/protocol/library/libraryItem";
import { PageChange } from "@fleetfrog/protocol/library/pageStorage";

import { invalid, LocalGitFolderRefused, SaveIdReused } from "./clientFailure.ts";
import { readContent } from "./libraryContent.ts";
import {
  answeringOperation,
  dayFields,
  defaultLimit,
  machineFilter,
  operation,
  readNames,
  requestResult,
} from "./operation.ts";

import type { Client } from "@fleetfrog/protocol/dashboard/clientApi";

const mostFilesListed = 20;

const listedFile = ({ path, size, mediaType, missing }: LibraryItem["shown"]["files"][number]) => ({
  path,
  size,
  mediaType,
  missing,
});

export const refuseGitFolders = Effect.fnUntraced(function* (files: LibraryItem["shown"]["files"]) {
  const refused = files.find(({ path }) => isInGitFolder(path));

  if (refused) {
    return yield* new LocalGitFolderRefused({ path: refused.path });
  }

  return undefined;
});

const newestFirst = { by: "saved", descending: true } as const;

const Before = Schema.TemplateLiteralParser([Schema.Int, "/", LibraryRead.Item.fields.item]).pipe(
  Schema.middlewareDecoding((decoded, options) =>
    decoded.pipe(
      Effect.mapError(
        () =>
          new SchemaIssue.InvalidValue(
            { expected: "the before value from the previous page" },
            "[before]",
            options,
          ),
      ),
    ),
  ),
);

const { New, Version } = LibrarySave.fields.to.cases;

export const SaveDetails = Schema.Struct({
  save: LibrarySave.fields.save,
  title: Schema.optionalKey(New.fields.title),
  project: Schema.optionalKey(ProjectId),
  folder: New.fields.folder,
  item: Schema.optionalKey(Version.fields.item),
  expectedVersion: Schema.optionalKey(Version.fields.expectedVersion),
  kind: LibrarySave.fields.kind,
});

export const SaveInput = Schema.Struct({ ...SaveDetails.fields, files: FilesToSave });

const destination = Effect.fnUntraced(function* ({
  title,
  project,
  folder,
  item,
  expectedVersion,
}: typeof SaveInput.Type) {
  if (folder !== undefined && project === undefined) {
    return yield* invalid([
      {
        argument: "folder",
        message:
          "Folders belong to a project, so give a new item's project too. To move an existing item, use library-edit",
      },
    ]);
  }

  if (item !== undefined && expectedVersion !== undefined && project === undefined) {
    return Version.make({ item, expectedVersion, ...(title !== undefined && { title }) });
  }

  if (title !== undefined && item === undefined && expectedVersion === undefined) {
    return New.make({ title, project: project ?? null, ...(folder !== undefined && { folder }) });
  }

  return yield* invalid([
    {
      argument: null,
      message:
        "Give a title for a new item, with a project if it belongs to one. To add a version, give the item and the version you started from as its expected version, without a project",
    },
  ]);
});

export const startSave = Effect.fnUntraced(function* (
  client: Client,
  input: typeof SaveInput.Type,
) {
  const { save, kind, files } = input;
  const to = yield* destination(input);

  return yield* client("StartLibrarySave", {
    save,
    to,
    files,
    ...(kind !== undefined && { kind }),
  }).pipe(
    requestResult,
    Effect.catchTag("Conflict", () => new SaveIdReused()),
  );
});

const saveStatus = {
  Uploading: "SavingToLibrary",
  Saved: "SavedToLibrary",
} satisfies Record<LibrarySaveProgress["_tag"], typeof LibrarySaveReceipt.Type.status>;

export const saveReceipt = ({ item, save, _tag }: LibrarySaveProgress) => ({
  item,
  save,
  status: saveStatus[_tag],
});

export const libraryLink = (origin: string, item: string, version?: number) =>
  `${origin}/library/${item}${version === undefined ? "" : `/versions/${version}`}`;

const similarAdvice = {
  Uploading:
    "If yours is a new version of one of these, don't send the files: add a version to that item instead. If yours replaces one, archive it with library-archive after your files arrive, with this item as its replacement. Otherwise leave them alone.",
  Saved:
    "If yours replaces one of these, archive it with library-archive and this item as its replacement. Otherwise leave them alone.",
};

export const describeSimilar = (
  origin: string,
  progress: LibrarySaveProgress,
  now: LibrarySaveProgress["_tag"],
) =>
  progress._tag === "Uploading" && progress.similar
    ? {
        similar: {
          items: progress.similar.map((found) => ({
            ...found,
            link: libraryLink(origin, found.item),
          })),
          advice: similarAdvice[now],
        },
      }
    : {};

export const describeFolders = (progress: LibrarySaveProgress) =>
  progress._tag === "Uploading" && progress.folders
    ? {
        folders: {
          names: progress.folders,
          advice:
            "The project already has these folders. If one fits, move this item there with library-edit.",
        },
      }
    : {};

export const describeArchived = (
  origin: string,
  archived:
    | (LibraryArchived & Partial<Pick<LibraryListing, "source" | "reportedOrigin">>)
    | undefined,
) => {
  if (!archived) {
    return {};
  }

  const { at, reason, replacement } = archived;

  return {
    archived: {
      at,
      reason,
      ...(archived.source
        ? { source: archived.source }
        : archived.reportedOrigin && { reportedOrigin: archived.reportedOrigin }),
      replacement: replacement && {
        ...replacement,
        link: libraryLink(origin, replacement.item),
      },
    },
  };
};

const describeSave = (origin: string, progress: LibrarySaveProgress) =>
  progress._tag === "Saved"
    ? {
        receipt: saveReceipt(progress),
        version: progress.version,
        link: libraryLink(origin, progress.item),
        uploads: [],
      }
    : {
        receipt: saveReceipt(progress),
        link: libraryLink(origin, progress.item),
        uploads: progress.waiting.map((path) => ({
          path,
          address: addressUnder(origin + progress.address, path),
        })),
        expiresAt: progress.expiresAt,
        ...describeSimilar(origin, progress, progress._tag),
        ...describeFolders(progress),
      };

type Names = Effect.Success<ReturnType<typeof readNames>>;
type Source = Pick<LibraryListing, "source" | "reportedOrigin">;

function describeSource(names: Names, project: string | null, { source, reportedOrigin }: Source) {
  const { projectName, machineName } = names({ project, machine: source?.machine ?? null });

  return {
    project,
    projectName,
    source: source && { ...source, machineName },
    ...(!source && reportedOrigin && { reportedOrigin }),
  };
}

const describePlace = ({ folder, pinned }: Pick<LibraryItem, "folder" | "pinned">) => ({
  ...(folder !== null && { folder }),
  ...(pinned && { pinned }),
});

const describeListing = (names: Names, origin: string, listing: LibraryListing) => ({
  ...Struct.pick(listing, ["item", "title"]),
  id: listing.item,
  name: listing.title,
  ...describeArchived(origin, listing.archived),
  ...Struct.pick(listing, ["version", "kind", "savedAt", "size", "files", "filesMissing"]),
  lead: listing.lead.path,
  ...describeSource(names, listing.project, listing),
  ...describePlace(listing),
  link: libraryLink(origin, listing.item),
  ...(listing.match && { match: listing.match }),
});

function describeItem(names: Names, origin: string, found: LibraryItem) {
  const { item, title, project, shown, versions } = found;
  const version = versions.find(({ version: number }) => number === shown.version) ?? versions[0];

  return {
    item,
    title,
    ...describeArchived(origin, found.archived),
    ...(found.pageStorage?.length && { pageStorage: found.pageStorage }),
    ...Struct.pick(version, ["version", "kind", "savedAt"]),
    latestVersion: versions[0].version,
    ...describeSource(names, project, version),
    ...describePlace(found),
  };
}

const mostPinsRead = 10;

export const readProjectLibraries = Effect.fnUntraced(function* (client: Client) {
  const counts = yield* client("LibraryCounts", {}).pipe(requestResult);

  return Effect.fnUntraced(function* (projectId: typeof ProjectId.Type) {
    const counted = counts.filter(({ project }) => project === projectId);
    const folders = new Set(counted.flatMap(({ folder }) => folder ?? []));

    const { items } =
      counted.length === 0
        ? { items: [] }
        : yield* client("LibraryItems", {
            sort: newestFirst,
            projects: [projectId],
            limit: mostPinsRead,
          }).pipe(requestResult);

    return {
      libraryItems: counted.reduce((sum, count) => sum + count.items, 0),
      libraryFolders: [...folders].toSorted((a, b) => a.localeCompare(b, "en")),
      pinnedItems: items.filter(({ pinned }) => pinned).map(Struct.pick(["item", "title"])),
    };
  });
});

const itemOrVersion = {
  item: LibraryVersion.fields.item,
  version: Schema.optionalKey(LibraryVersion.fields.version),
};

const legacyOperations = [
  operation(
    "library-search",
    "read",
    [],
    "",
    Schema.Struct({
      text: LibraryRead.Items.fields.text,
      project: Schema.optionalKey(ProjectId),
      folder: Schema.optionalKey(LibraryFolderPath),
      machine: machineFilter,
      kind: Schema.optionalKey(LibraryKind),
      sha256: LibraryRead.Items.fields.sha256,
      archived: LibraryRead.Items.fields.archived,
      ...dayFields,
      before: Schema.optionalKey(Before),
      limit: LibraryRead.Items.fields.limit,
    }),
    Effect.fnUntraced(function* (client, input, origin) {
      const { text, project, folder, machine, kind, sha256, archived } = input;
      const { from, to, timeZone, before } = input;

      const { found, names } = yield* Effect.all(
        {
          found: client("LibraryItems", {
            sort: newestFirst,
            limit: input.limit ?? defaultLimit,
            ...wholeDays({ from, to }, timeZone ?? DateTime.zoneMakeLocal()),
            ...(text !== undefined && { text }),
            ...(project && { projects: [project] }),
            ...(folder && { folders: [folder] }),
            ...(machine && { machines: [machine] }),
            ...(kind && { kinds: [kind] }),
            ...(sha256 !== undefined && { sha256 }),
            ...(archived !== undefined && { archived }),
            ...(before && { after: { key: before[0], item: before[2] } }),
          }),
          names: readNames(client, project),
        },
        { concurrency: 2 },
      ).pipe(requestResult);

      const next = found.next && `${found.next.key}/${found.next.item}`;

      return {
        items: found.items.map((listing) => describeListing(names, origin, listing)),
        ...(found.archived !== undefined &&
          found.archived > 0 && { archivedMatches: found.archived }),
        before: next,
        ...(next && !text && !folder && archived === undefined && { next: `items:${next}` }),
      };
    }),
  ),
  answeringOperation(
    "library-show",
    "read",
    [],
    "",
    Schema.Struct({
      ...LibraryRead.Item.fields,
      path: Schema.optionalKey(LibraryRead.File.fields.path),
      offset: LibraryRead.File.fields.offset,
      only: Schema.optionalKey(Schema.Literal("details")),
    }).check(
      Schema.makeFilter(({ path, only }) => path === undefined || only === undefined, {
        expected: "path or only, not both",
      }),
    ),
    Effect.fnUntraced(function* (client, { path, offset, only, ...input }, origin) {
      const { found, names } = yield* Effect.all(
        { found: client("LibraryItem", input), names: readNames(client) },
        { concurrency: 2 },
      ).pipe(requestResult);

      const { version, lead, files } = found.shown;

      const file =
        path === undefined ? lead : files.find(({ path: candidate }) => candidate === path);

      if (!file) {
        return yield* new LibraryFileMissing();
      }

      const itemLink = libraryLink(origin, found.item, input.version);

      if (only === "details") {
        return {
          value: {
            ...describeItem(names, origin, found),
            link: itemLink,
            fileCount: files.length,
            files: files.map(listedFile),
          },
          image: null,
        };
      }

      const details =
        path === undefined
          ? {
              ...describeItem(names, origin, found),
              fileCount: files.length,
              files: files.slice(0, mostFilesListed).map(listedFile),
            }
          : {
              item: found.item,
              ...describeArchived(origin, found.archived),
              version,
            };

      const value = {
        ...details,
        link: itemLink,
        file: Struct.pick(file, ["path", "size", "mediaType"]),
      };

      const { fields, image } = yield* readContent(
        client,
        origin,
        { item: found.item, version, path: file.path, ...(offset !== undefined && { offset }) },
        path !== undefined,
      );

      return { value: { ...value, ...fields }, image };
    }),
  ),
  operation(
    "library-edit",
    "additive",
    [],
    "Rename, move or pin an item. Empty folder or project removes it from that group. Use existing project folders where possible. To rename a folder including items in the Trash, give only project, folder and renameFolder. To set a saved page localStorage value, read keys with library-show then give only item, pageKey and pageValue.",
    Schema.Struct({
      item: Schema.optionalKey(LibraryEdit.fields.item),
      ...Struct.pick(LibraryEdit.fields, ["title", "pinned"]),
      renameFolder: Schema.optionalKey(LibraryFolder),
      pageKey: Schema.optionalKey(PageChange.cases.Set.fields.key),
      pageValue: Schema.optionalKey(PageChange.cases.Set.fields.value),
      project: Schema.optionalKey(Schema.Union([ProjectId, Schema.Literal("")])),
      folder: Schema.optionalKey(Schema.Union([LibraryFolderPath, Schema.Literal("")])),
    }),
    Effect.fnUntraced(function* (
      client,
      { item, project, folder, renameFolder, pageKey, pageValue, ...edit },
      origin,
    ) {
      if (pageKey !== undefined || pageValue !== undefined) {
        if (
          !item ||
          pageKey === undefined ||
          pageValue === undefined ||
          project !== undefined ||
          folder !== undefined ||
          renameFolder !== undefined ||
          edit.title !== undefined ||
          edit.pinned !== undefined
        ) {
          return yield* invalid([
            {
              argument: null,
              message: "To set a page value, give only item, pageKey and pageValue",
            },
          ]);
        }

        const revision = yield* client("SavePageStorage", {
          item,
          change: { _tag: "Set", key: pageKey, value: pageValue },
        }).pipe(requestResult);

        if (revision === null) {
          return yield* invalid([
            {
              argument: "pageValue",
              message: "This item's page storage is full. Use a shorter value",
            },
          ]);
        }

        return { item, pageKey, link: libraryLink(origin, item) };
      }

      if (renameFolder !== undefined) {
        if (
          !project ||
          !folder ||
          item !== undefined ||
          edit.title !== undefined ||
          edit.pinned !== undefined
        ) {
          return yield* invalid([
            {
              argument: null,
              message: "To rename a folder, give only project, folder and renameFolder",
            },
          ]);
        }

        if (folder === renameFolder) {
          return yield* invalid([
            { argument: "renameFolder", message: "Give a different folder name" },
          ]);
        }

        yield* client("RenameLibraryFolder", { project, folder, name: renameFolder }).pipe(
          requestResult,
        );

        return { project, previousFolder: folder, folder: renameFolder };
      }

      if (item === undefined) {
        return yield* invalid([{ argument: "item", message: "Give the item to edit" }]);
      }

      yield* client("EditLibraryItem", {
        item,
        ...edit,
        ...(project !== undefined && { project: project || null }),
        ...(folder !== undefined && { folder: folder || null }),
      }).pipe(requestResult);

      return yield* client("LibraryItem", { item }).pipe(
        requestResult,
        Effect.map((found) => ({
          ...Struct.pick(found, ["item", "title", "project", "folder", "pinned"]),
          link: libraryLink(origin, item),
        })),
      );
    }),
  ),
  operation(
    "library-archive",
    "additive",
    [],
    "Hide a wrong or superseded item from searches. Its link still works. Give a reason and replacement if known. Don't archive for age or partial overlap. Scripts should print the whole reply to link the change to this session.",
    LibraryArchiving,
    (client, input) => client("ArchiveLibraryItem", input).pipe(requestResult),
  ),
  operation(
    "library-trashed",
    "read",
    [],
    "List items and versions in the Trash with their erasure dates.",
    Schema.Struct({}),
    (client) =>
      client("LibraryTrash", {}).pipe(
        requestResult,
        Effect.map((items) => ({ items })),
      ),
  ),
  operation(
    "library-trash",
    "destructive",
    [],
    "Move an item or one version to the Trash for 30 days. For immediate erasure, use actions-list.",
    Schema.Struct(itemOrVersion),
    (client, { item, version = null }) =>
      client("TrashFromLibrary", { item, version }).pipe(
        requestResult,
        Effect.as({ item, version, status: "Trashed" }),
      ),
  ),
  operation(
    "library-restore",
    "additive",
    [],
    "Unarchive an item. Set trash to restore a trashed item, or give version to restore just that version.",
    Schema.Struct({ ...itemOrVersion, trash: Schema.optionalKey(Schema.Boolean) }),
    (client, { item, trash, version }, origin) => {
      const fromTrash = trash || version !== undefined;

      return (
        fromTrash
          ? client("RestoreToLibrary", { item, version: version ?? null })
          : client("UnarchiveLibraryItem", { item })
      ).pipe(
        requestResult,
        Effect.as({
          item,
          ...(version !== undefined && { version }),
          status: fromTrash ? "OutOfTrash" : "RestoredInLibrary",
          link: libraryLink(origin, item, version),
        }),
      );
    },
  ),
  operation(
    "library-cancel",
    "destructive",
    [],
    "Cancel this client's unfinished upload by save ID.",
    Schema.Struct({ save: LibrarySave.fields.save }),
    (client, { save }) =>
      client("CancelLibrarySave", { save }).pipe(
        requestResult,
        Effect.as({ save, status: "CancellationRequested" }),
      ),
  ),
];

const legacyFiles = [
  operation("library-save", "additive", ["save"], "", SaveInput, (client, input, origin) =>
    startSave(client, input).pipe(Effect.map((progress) => describeSave(origin, progress))),
  ),
  operation(
    "library-download",
    "read",
    [],
    "",
    LibraryRead.Item,
    Effect.fnUntraced(function* (client, input, origin) {
      const found = yield* client("LibraryItem", input).pipe(requestResult);
      const { item, title, shown } = found;
      yield* refuseGitFolders(shown.files);

      const { address, expiresAt } = yield* client("DownloadFromLibrary", {
        item,
        version: shown.version,
      }).pipe(requestResult);

      return {
        item,
        title,
        ...describeArchived(origin, found.archived),
        version: shown.version,
        link: libraryLink(origin, item, input.version),
        expiresAt,
        files: shown.files.map((file) => ({
          ...file,
          address: addressUnder(origin + address, file.path),
        })),
      };
    }),
  ),
];

export const storageOperation = operation(
  "library-storage",
  "read",
  [],
  "Show bytes used and allowance. Set missing for known missing files in your Library, all for hub totals (admin settings access).",
  Schema.Struct({
    all: Schema.optionalKey(Schema.Boolean),
    missing: Schema.optionalKey(Schema.Boolean),
  }),
  Effect.fnUntraced(function* (client, { all = false, missing }) {
    const storage = yield* client("LibrarySpace", { all }).pipe(requestResult);

    return {
      ...storage,
      ...(missing && { missing: yield* client("MissingLibraryFiles", {}).pipe(requestResult) }),
    };
  }),
);

export const oldLibrary = [...legacyOperations, ...legacyFiles];

export function continueLibrarySearch(name: string, args: unknown) {
  if (
    name === "library-search" &&
    Predicate.hasProperty(args, "after") &&
    Predicate.isString(args.after) &&
    args.after.startsWith("items:") &&
    !["before", "text", "folder", "archived"].some((key) => key in args)
  ) {
    return { ...Struct.omit(args, ["after"]), before: args.after.slice("items:".length) };
  }

  return args;
}

export function previousLibraryCall(name: string, args: unknown) {
  if (!Predicate.isObject(args)) {
    return undefined;
  }

  switch (name) {
    case "library-save":
      if (!("title" in args || "item" in args)) {
        return undefined;
      }

      break;
    case "library-search":
      if (["query", "in", "scope", "after", "pinned", "author"].some((key) => key in args)) {
        return undefined;
      }

      break;
    case "library-show":
    case "library-download":
      if (!("item" in args)) {
        return undefined;
      }

      break;
  }

  return oldLibrary.find((tool) => tool.name === name);
}
