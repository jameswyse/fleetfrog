import { Array, Effect } from "effect";

import { kindOf, mediaTypeOf } from "@fleetfrog/protocol/library/libraryFiles";
import { nameKey } from "@fleetfrog/protocol/library/libraryNames";

import { labelOf, refuse } from "./libraryTree.ts";
import { contentsOf, type FileInSave } from "./saveItem.ts";
import { findSimilar } from "./similarFiles.ts";
import { createFolder, folderInside, pathInside, setFolder, splitPath } from "./treeEdits.ts";

import type { SaveToLibrary } from "@fleetfrog/protocol/library/libraryChanges";

import type { LibraryTree, TreeItem } from "./libraryTree.ts";

type SentFile = SaveToLibrary["files"][number];

export interface SentFiles extends Pick<
  SaveToLibrary,
  "into" | "remove" | "keepTogether" | "opensTo"
> {
  readonly files: Array.NonEmptyReadonlyArray<
    FileInSave & Pick<SentFile, "replaces" | "description">
  >;
}

const askForPlace = Effect.fnUntraced(function* (tree: LibraryTree, { files }: SentFiles) {
  const folders = [...tree.items.values()].flatMap((folder) =>
    folder.isFolder && tree.stateOf(folder.id) === "Current"
      ? {
          id: folder.id,
          path: tree.chainFrom(folder.id).map(labelOf).toReversed(),
          project: folder.project,
          description: folder.description,
        }
      : [],
  );

  const similar = yield* findSimilar(tree, {
    names: files.map(({ path }) => splitPath(path).name),
    within: null,
  });

  return yield* refuse({ _tag: "NeedsPlace", folders, similar });
});

const isWebsite = (files: SentFiles["files"]) =>
  files.length > 1 &&
  kindOf(files.map(({ path }) => ({ path, mediaType: mediaTypeOf(path) }))) === "website";

const openFolder = Effect.fnUntraced(function* (
  tree: LibraryTree,
  { into, files, keepTogether }: SentFiles,
  agreed: boolean,
) {
  if (into === undefined) {
    return null;
  }

  if ("create" in into) {
    const folder = yield* createFolder(tree, into.create, agreed);
    const website = isWebsite(files) && tree.keptAbove(folder.id) === undefined;

    yield* setFolder(tree, { id: folder.id, keepTogether: keepTogether ?? website }, agreed);

    return tree.items.get(folder.id) ?? folder;
  }

  const folder = yield* tree.folderAt(into);

  if (keepTogether !== undefined && keepTogether !== folder.keepTogether) {
    yield* setFolder(tree, { id: folder.id, keepTogether }, agreed);
  }

  if (!("folder" in into) || into.version === undefined) {
    return folder;
  }

  if (folder.version === null || !folder.keepTogether) {
    return yield* refuse({ _tag: "NotInThisState", id: folder.id });
  }

  return folder.version === into.version
    ? folder
    : yield* refuse({
        _tag: "OutOfDate",
        files: [{ id: folder.id, name: labelOf(folder), version: folder.version }],
      });
});

const checkVersions = Effect.fnUntraced(function* (
  tree: LibraryTree,
  { into, files, remove }: SentFiles,
  folder: TreeItem | null,
) {
  const updates = into !== undefined && "version" in into;
  const isInside = (id: string) => tree.chainFrom(id).some((above) => above.id === folder?.id);

  const outOfDate = yield* Effect.forEach(files, ({ replaces }) =>
    Effect.gen(function* () {
      if (!replaces) {
        return null;
      }

      const { id, version } = replaces;
      const item = yield* tree.needCurrent(id);

      if (item.isFolder || item.version === null || (updates && !isInside(id))) {
        return yield* refuse({ _tag: "NotFound", id });
      }

      return item.version === version ? null : { id, name: labelOf(item), version: item.version };
    }),
  );

  const moved = outOfDate.filter((file) => file !== null);

  if (Array.isReadonlyArrayNonEmpty(moved)) {
    return yield* refuse({ _tag: "OutOfDate", files: moved });
  }

  for (const id of remove ?? []) {
    const item = yield* tree.needCurrent(id);

    if (item.isFolder || !isInside(id)) {
      return yield* refuse({ _tag: "NotFound", id });
    }

    tree.change(item, { trashed: true, leftOutOf: tree.keptAbove(id)?.id ?? null });
  }

  return undefined;
});

const placeFile = Effect.fnUntraced(function* (
  tree: LibraryTree,
  folder: TreeItem,
  path: string,
  updates: boolean,
) {
  const { folders, name } = splitPath(path);
  const parent = yield* folderInside(tree, folder.id, folders);
  const held = updates ? yield* tree.holderOf(parent, name) : [];

  return held.find(({ isFolder }) => !isFolder) ?? tree.create({ isFolder: false, parent, name });
});

const fileAt = Effect.fnUntraced(function* (tree: LibraryTree, folder: TreeItem, path: string) {
  const files = yield* tree.filesUnder(folder.id);

  return (
    files.find((file) => nameKey(pathInside(tree, folder.id, file.id)) === nameKey(path)) ??
    (yield* refuse({ _tag: "NotFound", id: folder.id }))
  );
});

const rememberPaths = (tree: LibraryTree, folder: TreeItem, paths: ReadonlyMap<string, string>) => {
  const kept = tree.keptAbove(folder.id);

  if (kept) {
    const above = pathInside(tree, kept.id, folder.id);
    const base = above === "" ? "" : `${above}/`;

    tree.touch(folder.id, {
      paths: new Map([...paths].map(([id, path]) => [id, base + path])),
      saved: true,
    });
  }
};

export const saveFiles = Effect.fnUntraced(function* (
  tree: LibraryTree,
  sent: SentFiles,
  agreed: boolean,
) {
  const folder = yield* openFolder(tree, sent, agreed);
  yield* checkVersions(tree, sent, folder);
  const updates = sent.into !== undefined && "version" in sent.into;
  const paths = new Map<string, string>();
  const sentTo = new Set<string>();

  for (const file of sent.files) {
    const { path, replaces, description, sameAs } = file;

    if (!replaces && !folder) {
      return yield* askForPlace(tree, sent);
    }

    const item =
      replaces || !folder
        ? yield* tree.needCurrent(replaces?.id ?? "")
        : yield* placeFile(tree, folder, path, updates);

    if (sentTo.has(item.id)) {
      return yield* refuse({
        _tag: "NameTaken",
        id: item.id,
        name: labelOf(item),
        folder: false,
        version: item.version,
        description: item.description,
      });
    }

    sentTo.add(item.id);

    if (!replaces) {
      paths.set(item.id, path);
    }

    if (sameAs === null || !tree.keptAbove(item.id)) {
      tree.addVersion(item, contentsOf(file));
    }

    tree.touch(item.id, { saved: true });

    if (description !== undefined) {
      tree.change(item, { description });
    }
  }

  for (const [id, original] of tree.originals) {
    const created = original === null ? tree.items.get(id) : undefined;

    if (created) {
      yield* tree.requireName(created);
    }
  }

  if (folder) {
    rememberPaths(tree, folder, paths);
    const wanted = sent.opensTo;
    const main = isWebsite(sent.files) && folder.keepTogether && folder.opensTo === null;

    const opensTo =
      wanted === undefined && main && tree.originals.get(folder.id) === null
        ? sent.files.find(({ path }) => /^index\.html?$/iu.test(path))?.path
        : wanted;

    if (opensTo !== undefined) {
      yield* setFolder(
        tree,
        {
          id: folder.id,
          opensTo: opensTo === null ? null : (yield* fileAt(tree, folder, opensTo)).id,
        },
        agreed,
      );
    }
  } else if (sent.opensTo !== undefined || sent.keepTogether !== undefined) {
    return yield* askForPlace(tree, sent);
  }

  return { folder, files: [...sentTo] };
});
