import { Array, Effect } from "effect";

import {
  LibraryItemMissing,
  LibraryVersionOutOfDate,
} from "@fleetfrog/protocol/library/libraryItem";
import {
  freeName,
  nameFromTitle,
  nameKey,
  withExtensionOf,
} from "@fleetfrog/protocol/library/libraryNames";

import { requireProject } from "./libraryAccess.ts";
import { labelOf, refuse } from "./libraryTree.ts";
import { describeFiles } from "./saveContents.ts";
import { folderInside, pathInside, removeEmptyFolders, splitPath, leaveOut } from "./treeEdits.ts";

import type { LibraryKind } from "@fleetfrog/protocol/library/libraryFiles";
import type { LibrarySave } from "@fleetfrog/protocol/library/libraryItem";

import type { Contents, LibraryTree, TreeItem } from "./libraryTree.ts";

export const unsorted = "Unsorted";

export interface FileInSave {
  readonly position: number;
  readonly path: string;
  readonly sameAs: string | null;
}
export type FilesInSave = Array.NonEmptyReadonlyArray<FileInSave>;

type To = LibrarySave["to"];

export function contentsOf({ position, path, sameAs }: FileInSave, kind?: LibraryKind): Contents {
  const chosen = kind && { kind };

  return sameAs === null
    ? { from: "Upload", position, ...chosen }
    : { from: "Version", version: sameAs, path, ...chosen };
}

const ordinaryFolder = (tree: LibraryTree, parent: string, name: string) =>
  tree
    .children(parent)
    .find(
      (child) =>
        child.isFolder &&
        !child.keepTogether &&
        tree.stateOf(child.id) === "Current" &&
        nameKey(labelOf(child)) === nameKey(name),
    );

export const findPath = (tree: LibraryTree, base: string, names: readonly string[]) => {
  let folder: TreeItem | undefined = tree.items.get(base);

  for (const name of names) {
    folder = folder && ordinaryFolder(tree, folder.id, name);
  }

  return folder;
};

export const unsortedFolder = Effect.fnUntraced(function* (tree: LibraryTree) {
  const held = yield* tree.holderOf(null, unsorted);
  const found = held.find(({ keepTogether }) => !keepTogether);
  const taken = yield* tree.takenIn(null);

  return (
    found ??
    tree.create({
      isFolder: true,
      parent: null,
      name: freeName(unsorted, { taken, folder: true }),
    })
  );
});

export const itemFolder = Effect.fnUntraced(function* (
  tree: LibraryTree,
  { project, folder }: { readonly project: string | null; readonly folder?: string | null },
) {
  if (project === null) {
    return yield* unsortedFolder(tree);
  }

  yield* requireProject(tree.owner, project);
  const base = yield* tree.projectFolder(project);

  if (folder === undefined || folder === null) {
    return base;
  }

  const name = nameFromTitle(folder, null);
  const found = findPath(tree, base.id, folder.split("/")) ?? ordinaryFolder(tree, base.id, name);

  if (found) {
    return found;
  }

  const taken = yield* tree.holderOf(base.id, name);

  return taken.length > 0 ? base : tree.create({ isFolder: true, parent: base.id, name });
});

const placeSet = Effect.fnUntraced(function* (
  tree: LibraryTree,
  folder: TreeItem,
  files: FilesInSave,
  kind: LibraryKind | undefined,
) {
  const held = yield* tree.filesUnder(folder.id);

  const existing = new Map(
    held.map((file) => [nameKey(pathInside(tree, folder.id, file.id)), file]),
  );

  const wanted = new Set(files.map(({ path }) => nameKey(path)));
  leaveOut(
    tree,
    folder,
    [...existing].flatMap(([path, file]) => (wanted.has(path) ? [] : file)),
  );
  const placed: string[] = [];

  for (const file of files) {
    const found = existing.get(nameKey(file.path));
    const { folders, name } = splitPath(file.path);

    const item =
      found ??
      tree.create({
        isFolder: false,
        parent: yield* folderInside(tree, folder.id, folders),
        name,
      });

    placed.push(item.id);

    if (!found || file.sameAs === null) {
      tree.addVersion(item, contentsOf(file));
    }
  }

  yield* removeEmptyFolders(tree, folder.id);

  const { kind: shown, lead } = yield* describeFiles(
    Array.map(files, ({ path }) => path),
    kind ?? null,
    () => Effect.succeed(null),
  );

  const current = tree.items.get(folder.id) ?? folder;

  if (shown === "website" && !placed.includes(current.opensTo ?? "")) {
    tree.change(current, { opensTo: placed[lead] ?? null });
  }

  tree.touch(folder.id, {
    paths: new Map(files.map(({ path }, index) => [placed[index] ?? "", path])),
    saved: true,
    ...(kind && { kind }),
  });
});

const saveNew = Effect.fnUntraced(function* (
  tree: LibraryTree,
  to: Extract<To, { _tag: "New" }>,
  { files, id, kind }: ItemContents,
) {
  const folder = yield* itemFolder(tree, to);
  const [first, second] = files;
  const isFolder = second !== undefined;
  const taken = yield* tree.takenIn(folder.id);

  const item = tree.create({
    id,
    isFolder,
    parent: folder.id,
    name: freeName(nameFromTitle(to.title, isFolder ? null : first.path), {
      taken,
      folder: isFolder,
    }),
    keepTogether: isFolder,
  });

  yield* isFolder
    ? placeSet(tree, item, files, kind)
    : Effect.sync(() => {
        tree.addVersion(item, contentsOf(first, kind));
      });
});

const rename = Effect.fnUntraced(function* (tree: LibraryTree, item: TreeItem, name: string) {
  if (name !== item.name) {
    const taken = yield* tree.takenIn(item.parent, item.id);
    tree.change(item, { name: freeName(name, { taken, folder: item.isFolder }) });
  }
});

export const itemToSave = Effect.fnUntraced(function* (tree: LibraryTree, id: string) {
  const item = yield* tree.find(id);

  if (!item || tree.stateOf(id) === "Trashed" || (item.isFolder && !item.keepTogether)) {
    return yield* new LibraryItemMissing();
  }

  return tree.stateOf(id) === "Archived" ? yield* new LibraryItemMissing({ archived: true }) : item;
});

const saveVersion = Effect.fnUntraced(function* (
  tree: LibraryTree,
  { item: id, expectedVersion, title, keepName }: Extract<To, { _tag: "Version" }>,
  { files, kind }: ItemContents,
) {
  const item = yield* itemToSave(tree, id);

  if (item.version !== expectedVersion) {
    return yield* new LibraryVersionOutOfDate({ latest: item.version ?? expectedVersion });
  }

  const [first, ...rest] = files;

  if (item.isFolder) {
    yield* placeSet(tree, item, files, kind);
    const current = tree.items.get(id) ?? item;

    return yield* rename(
      tree,
      current,
      title === undefined ? labelOf(current) : nameFromTitle(title, null),
    );
  }

  if (rest.length > 0) {
    return yield* refuse({ _tag: "OneFileOnly", id });
  }

  tree.addVersion(item, contentsOf(first, kind));

  if (keepName) {
    return undefined;
  }

  return yield* rename(
    tree,
    item,
    title === undefined
      ? withExtensionOf(labelOf(item), first.path)
      : nameFromTitle(title, first.path),
  );
});

export interface ItemContents {
  readonly id: string;
  readonly files: FilesInSave;
  readonly kind?: LibraryKind | undefined;
}

export const saveItem = Effect.fnUntraced(function* (
  tree: LibraryTree,
  to: To,
  contents: ItemContents,
) {
  yield* to._tag === "New" ? saveNew(tree, to, contents) : saveVersion(tree, to, contents);
});
