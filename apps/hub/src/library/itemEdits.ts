import { randomUUID } from "node:crypto";

import { Effect } from "effect";

import {
  LibraryArchiveReceipt,
  type LibraryArchiving,
  type LibraryEdit,
  LibraryFolderMissing,
  LibraryFolderNeedsProject,
  type LibraryFolderRename,
  LibraryFolderTaken,
  LibraryItemArchived,
  LibraryItemMissing,
  LibraryOnlyVersion,
  LibraryReplacementRefused,
  type LibraryTarget,
  LibraryVersionMissing,
} from "@fleetfrog/protocol/library/libraryItem";
import { freeName, nameFromTitle } from "@fleetfrog/protocol/library/libraryNames";

import { reportedOrigin } from "../history/reportedOrigin.ts";
import { transaction } from "../persistence/transaction.ts";
import { libraryEditor, projectsReady, requireProject } from "./libraryAccess.ts";
import { labelOf, openTree } from "./libraryTree.ts";
import { findPath, itemFolder, unsortedFolder } from "./saveItem.ts";
import { bringBack, moveVersion, pathInside, readVersions } from "./treeEdits.ts";
import { writeChange } from "./writeChange.ts";

import type { ItemState, LibraryTree, TreeItem } from "./libraryTree.ts";

const editLibrary = <A, E, R>(
  edit: (tree: LibraryTree, grant: string | null) => Effect.Effect<A, E, R>,
) =>
  transaction(
    Effect.gen(function* () {
      const caller = yield* libraryEditor;
      const grant = caller._tag === "Grant" ? caller.id : null;
      const tree = yield* openTree(caller.owner);
      const result = yield* edit(tree, grant);

      if (tree.originals.size > 0 || tree.versionsFlipped.size > 0) {
        yield* writeChange(tree, {
          id: randomUUID(),
          kind: "organize",
          request: "",
          grant,
          origin: reportedOrigin(caller),
        });
      }

      return result;
    }),
  );

const findItem = Effect.fnUntraced(function* (tree: LibraryTree, id: string, restoring = false) {
  const item = yield* tree.find(id);

  return item &&
    !item.released &&
    (!item.isFolder || item.keepTogether || (restoring && item.trashed))
    ? item
    : yield* new LibraryItemMissing();
});

const findKept = Effect.fnUntraced(function* (tree: LibraryTree, id: string) {
  const item = yield* findItem(tree, id);

  return tree.stateOf(id) === "Trashed" ? yield* new LibraryItemMissing() : item;
});

const placeOf = (tree: LibraryTree, { parent }: TreeItem) => {
  const base = tree.chainFrom(parent).at(-1);
  const project = base?.project ?? null;

  return {
    project,
    folder:
      (project !== null && base && parent !== null && pathInside(tree, base.id, parent)) || null,
  };
};

const folderFor = Effect.fnUntraced(function* (
  tree: LibraryTree,
  item: TreeItem,
  { project, folder }: Pick<typeof LibraryEdit.Type, "project" | "folder">,
) {
  const before = placeOf(tree, item);
  const destination = project === undefined ? before.project : project;

  if (folder !== undefined && folder !== null && destination === null) {
    return yield* new LibraryFolderNeedsProject();
  }

  const moved = destination !== before.project;

  if (!moved && (folder === undefined || folder === before.folder)) {
    return item.parent;
  }

  if (folder !== undefined || destination === null || before.folder === null) {
    return (yield* itemFolder(tree, { project: destination, folder: folder ?? null })).id;
  }

  const base = yield* itemFolder(tree, { project: destination });

  return (findPath(tree, base.id, before.folder.split("/")) ?? base).id;
});

export const editItem = Effect.fn("Library.edit")(function* ({
  item: id,
  title,
  project,
  folder,
  pinned,
}: typeof LibraryEdit.Type) {
  yield* projectsReady(project);

  yield* editLibrary((tree) =>
    Effect.gen(function* () {
      yield* requireProject(tree.owner, project);
      const item = yield* findKept(tree, id);

      const parent = yield* folderFor(tree, item, {
        ...(project !== undefined && { project }),
        ...(folder !== undefined && { folder }),
      });

      const name =
        title === undefined
          ? labelOf(item)
          : nameFromTitle(title, item.isFolder ? null : labelOf(item));

      const patch: ItemState = {
        ...(parent !== item.parent && { parent }),
        ...((name !== item.name || parent !== item.parent) && {
          name: freeName(name, {
            taken: yield* tree.takenIn(parent, id),
            folder: item.isFolder,
          }),
        }),
        ...(pinned !== undefined && pinned !== item.pinned && { pinned }),
      };

      if (Object.keys(patch).length > 0) {
        tree.change(item, patch);
      }
    }).pipe(Effect.catchTag("LibraryRefused", () => Effect.fail(new LibraryItemMissing()))),
  );
});

export const renameFolder = Effect.fn("Library.renameFolder")(function* ({
  project,
  folder,
  name,
}: typeof LibraryFolderRename.Type) {
  yield* projectsReady(project);

  yield* editLibrary((tree) =>
    Effect.gen(function* () {
      yield* requireProject(tree.owner, project);
      const base = tree.children(null).find((item) => item.project === project);
      const found = base && findPath(tree, base.id, folder.split("/"));

      if (!base || !found || pathInside(tree, base.id, found.id) !== folder) {
        return yield* new LibraryFolderMissing();
      }

      const { folder: above } = placeOf(tree, found);

      const last =
        above !== null && name.startsWith(`${above}/`) ? name.slice(above.length + 1) : name;

      const renamed = nameFromTitle(last, null);
      const holders = yield* tree.holderOf(found.parent, renamed);

      if (holders.some(({ id }) => id !== found.id)) {
        return yield* new LibraryFolderTaken();
      }

      return renamed === found.name ? undefined : tree.change(found, { name: renamed });
    }),
  );
});

interface ArchiveAsked extends Pick<LibraryArchiving, "item"> {
  readonly reason?: string | null;
  readonly replacement?: string | null;
}

const receiptFor = (item: string, archive: string) =>
  LibraryArchiveReceipt.make({ item, archive, status: "ArchivedInLibrary" });

export const archiveItem = Effect.fn("Library.archive")(
  ({ item: id, reason = null, replacement = null }: ArchiveAsked) =>
    editLibrary((tree, grant) =>
      Effect.gen(function* () {
        const item = yield* findKept(tree, id);

        if (tree.stateOf(id) === "Archived") {
          const { archive } = item;

          return archive?.by === grant &&
            archive.reason === reason &&
            archive.replacement === replacement
            ? receiptFor(id, archive.id)
            : yield* new LibraryItemArchived();
        }

        if (replacement !== null) {
          const found = yield* tree.find(replacement);

          if (!found || tree.stateOf(replacement) === "Trashed") {
            return yield* new LibraryReplacementRefused({ because: "Missing" });
          }

          if (tree.stateOf(replacement) === "Archived") {
            return yield* new LibraryReplacementRefused({ because: "Archived" });
          }
        }

        const archive = randomUUID();
        tree.change(item, { archive: { id: archive, by: grant, reason, replacement } });

        return receiptFor(id, archive);
      }),
    ),
);

const putBack = Effect.fnUntraced(function* (tree: LibraryTree, item: TreeItem, patch: ItemState) {
  const above = tree.chainFrom(item.parent);
  const lost = above.findLastIndex(({ id }) => tree.stateOf(id) !== "Current");
  const place = above[lost + 1] ?? (item.isFolder && above.length === 0 ? null : undefined);

  const folder = place === undefined ? yield* unsortedFolder(tree) : place;

  yield* bringBack(tree, item, folder === null ? undefined : { folder: folder.id }, patch).pipe(
    Effect.catchTag(["LibraryRefused", "ProjectsUnavailable"], () =>
      Effect.fail(new LibraryItemMissing()),
    ),
  );
});

export const unarchiveItem = Effect.fn("Library.unarchive")(({ item: id }: ArchiveAsked) =>
  editLibrary((tree) =>
    Effect.gen(function* () {
      const item = yield* findKept(tree, id);

      if (tree.stateOf(id) === "Archived") {
        yield* putBack(tree, item, { archive: null });
      }
    }),
  ),
);

const changeVersion = Effect.fnUntraced(function* (
  tree: LibraryTree,
  item: TreeItem,
  { version, trashed }: { readonly version: number; readonly trashed: boolean },
) {
  if (tree.stateOf(item.id) === "Trashed") {
    return yield* new LibraryItemMissing();
  }

  const versions = yield* readVersions(tree, item.id);
  const found = versions.find(({ number }) => number === version);

  if (!found) {
    return yield* new LibraryVersionMissing();
  }

  return found.trashed === trashed
    ? undefined
    : yield* moveVersion(tree, item, { version, trashed }).pipe(
        Effect.catchTag("LibraryRefused", () => Effect.fail(new LibraryOnlyVersion())),
      );
});

export const trash = Effect.fn("Library.trash")(({ item: id, version }: LibraryTarget) =>
  editLibrary((tree) =>
    Effect.gen(function* () {
      const item = yield* findItem(tree, id);

      if (version !== null) {
        yield* changeVersion(tree, item, { version, trashed: true });
      } else if (!item.trashed) {
        tree.change(item, { trashed: true });
      }
    }),
  ),
);

export const restore = Effect.fn("Library.restore")(({ item: id, version }: LibraryTarget) =>
  editLibrary((tree) =>
    Effect.gen(function* () {
      const item = yield* findItem(tree, id, version === null);

      if (version !== null) {
        yield* changeVersion(tree, item, { version, trashed: false }).pipe(
          Effect.catchTag("LibraryOnlyVersion", () => Effect.fail(new LibraryVersionMissing())),
        );
      } else if (item.trashed && item.archive !== null) {
        tree.change(item, { trashed: false });
      } else if (tree.stateOf(id) === "Trashed") {
        yield* putBack(tree, item, { trashed: false });
      }
    }),
  ),
);
