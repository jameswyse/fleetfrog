import { Array, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { freeName } from "@fleetfrog/protocol/library/libraryNames";

import { labelOf, refuse } from "./libraryTree.ts";

import type { LibraryPlace } from "@fleetfrog/protocol/library/libraryEntries";
import type { LibraryKind } from "@fleetfrog/protocol/library/libraryFiles";

import type { ItemState, LibraryTree, TreeItem } from "./libraryTree.ts";

const decodeVersions = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ id: Schema.String, number: Schema.Int, trashed: Schema.Boolean })),
);

const decodeListed = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      path: Schema.String,
      file: Schema.NullOr(Schema.String),
      version: Schema.NullOr(Schema.String),
      current: Schema.Boolean,
    }),
  ),
);

const decodeIds = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ id: Schema.String })));

export const requireApart = Effect.fnUntraced(function* (tree: LibraryTree, id: string) {
  const [nearest, further] = tree.chainFrom(id).filter(({ keepTogether }) => keepTogether);

  const below = tree
    .foldersFrom(id)
    .slice(1)
    .flatMap((folder) => tree.items.get(folder) ?? [])
    .find(({ keepTogether }) => keepTogether);

  const inner = nearest && (below ?? (further && nearest));

  return yield* inner
    ? refuse({ _tag: "KeptTogether", id: inner.id, name: labelOf(inner) })
    : Effect.void;
});

export const createFolder = Effect.fnUntraced(function* (
  tree: LibraryTree,
  {
    id,
    name,
    in: place,
    description = null,
    keepTogether = false,
  }: {
    readonly id?: string;
    readonly name: string;
    readonly in: LibraryPlace | null;
    readonly description?: string | null | undefined;
    readonly keepTogether?: boolean | undefined;
  },
  agreed: boolean,
) {
  if (place === null && !agreed) {
    return yield* refuse({ _tag: "NeedsAgreement", to: "add a top-level folder" });
  }

  const folder = tree.create({
    ...(id !== undefined && { id }),
    isFolder: true,
    parent: place === null ? null : (yield* tree.folderAt(place)).id,
    name,
    description,
    keepTogether,
  });

  yield* requireApart(tree, folder.id);
  yield* tree.requireName(folder);

  return folder;
});

interface FolderSettings {
  readonly id: string;
  readonly keepTogether?: boolean | undefined;
  readonly opensTo?: string | null | undefined;
}

export const setFolder = Effect.fnUntraced(function* (
  tree: LibraryTree,
  { id, keepTogether, opensTo }: FolderSettings,
  agreed: boolean,
) {
  const folder = yield* tree.needCurrent(id);

  if (!folder.isFolder) {
    return yield* refuse({ _tag: "NotInThisState", id });
  }

  if (keepTogether === true && folder.project !== null) {
    return yield* refuse({ _tag: "ProjectFolder", id });
  }

  if (keepTogether === true && !agreed && tree.originals.get(id) !== null) {
    return yield* refuse({ _tag: "NeedsAgreement", to: "keep a folder together" });
  }

  if (opensTo !== undefined && opensTo !== null) {
    const file = yield* tree.needCurrent(opensTo);

    if (file.isFolder || !tree.chainFrom(opensTo).some((above) => above.id === id)) {
      return yield* refuse({ _tag: "NotFound", id: opensTo });
    }
  }

  tree.change(folder, {
    ...(keepTogether !== undefined && { keepTogether }),
    ...(opensTo !== undefined && { opensTo }),
  });

  return yield* requireApart(tree, id);
});

export const folderInside = Effect.fnUntraced(function* (
  tree: LibraryTree,
  base: string,
  names: readonly string[],
) {
  let parent = base;

  for (const name of names) {
    const found = (yield* tree.holderOf(parent, name)).find(({ isFolder }) => isFolder);
    parent = (found ?? tree.create({ isFolder: true, parent, name })).id;
  }

  return parent;
});

export const splitPath = (path: string) => {
  const names = path.split("/");

  return { folders: names.slice(0, -1), name: names.at(-1) ?? path };
};

export const pathInside = (tree: LibraryTree, base: string, id: string) =>
  tree.chainFrom(id).slice(0, -tree.chainFrom(base).length).map(labelOf).toReversed().join("/");

export const removeEmptyFolders = Effect.fnUntraced(function* (tree: LibraryTree, base: string) {
  const [, ...folders] = tree.foldersFrom(base);
  yield* tree.loadInside(folders);

  for (const id of folders.toReversed()) {
    const folder = tree.items.get(id);
    const children = tree.children(id);

    if (folder && children.every((child) => tree.stateOf(child.id) !== "Current")) {
      for (const child of children) {
        tree.change(child, { parent: null });
      }

      tree.removeFolder(folder);
    }
  }
});

export const bringBack = Effect.fnUntraced(function* (
  tree: LibraryTree,
  item: TreeItem,
  to: LibraryPlace | undefined,
  patch: ItemState,
) {
  if (to === undefined && item.parent === null && !item.isFolder) {
    return yield* refuse({ _tag: "FolderGone", id: item.id });
  }

  const placed = to === undefined ? item.parent : (yield* tree.folderAt(to)).id;

  if (placed !== null && tree.stateOf(placed) !== "Current") {
    return yield* refuse({ _tag: "FolderGone", id: placed });
  }

  if (tree.chainFrom(placed).some(({ id }) => id === item.id)) {
    return yield* refuse({ _tag: "InsideItself", id: item.id });
  }

  const taken = yield* tree.takenIn(placed, item.id);

  const back = tree.change(item, {
    ...patch,
    parent: placed,
    name: item.name === null ? null : freeName(item.name, { taken, folder: item.isFolder }),
  });

  yield* requireApart(tree, item.id);

  return back;
});

export const readVersions = Effect.fnUntraced(function* (tree: LibraryTree, item: string) {
  const sql = yield* SqlClient.SqlClient;
  const moved = tree.versionsMoved.get(item);

  const found = yield* sql`select id,number,trashed_at is not null as trashed
    from library_versions where item_id=${item} and not released order by number desc`.pipe(
    Effect.flatMap(decodeVersions),
  );

  return found.map((version) => ({
    ...version,
    trashed: moved?.get(version.number) ?? version.trashed,
  }));
});

export const removeListed = Effect.fnUntraced(function* (
  tree: LibraryTree,
  files: readonly TreeItem[],
) {
  if (files.length === 0) {
    return;
  }

  const sql = yield* SqlClient.SqlClient;

  const unlisted = yield* sql`select distinct v.item_id as id from library_versions v
    where v.item_id=any(${files.map(({ id }) => id)}::uuid[])
      and not exists (select 1 from library_folder_files where file_version_id=v.id)`.pipe(
    Effect.flatMap(decodeIds),
  );

  const keep = new Set(unlisted.map(({ id }) => id));

  for (const file of files) {
    tree.change(file, keep.has(file.id) ? { trashed: true } : { parent: null, released: true });
  }
});

const placeListed = Effect.fnUntraced(function* (
  tree: LibraryTree,
  folder: TreeItem,
  save: string,
  { asNewVersions }: { readonly asNewVersions: boolean },
) {
  const sql = yield* SqlClient.SqlClient;

  const listed = yield* sql`select f.path,f.file_id as file,f.file_version_id as version,
      coalesce(v.sha256=(select sha256 from library_versions where item_id=f.file_id
        and trashed_at is null and not released order by number desc limit 1),false) as current
    from library_folder_files f left join library_versions v on v.id=f.file_version_id
    where f.version_id=${save} order by f.position`.pipe(Effect.flatMap(decodeListed));

  yield* tree.load(listed.flatMap(({ file }) => file ?? []));
  const inFolder = new Set((yield* tree.filesUnder(folder.id)).map(({ id }) => id));
  const wanted = new Set(listed.map(({ file }) => file));

  const unwanted = [...inFolder].flatMap((id) =>
    wanted.has(id) ? [] : (tree.items.get(id) ?? []),
  );

  if (asNewVersions) {
    for (const file of unwanted) {
      tree.change(file, { trashed: true });
    }
  } else {
    yield* removeListed(tree, unwanted);
  }

  const paths = new Map<string, string>();

  for (const { path, file: id, version, current } of listed) {
    const { folders, name } = splitPath(path);
    const file = id === null ? undefined : tree.items.get(id);

    if (version === null) {
      continue;
    }

    const parent = yield* folderInside(tree, folder.id, folders);

    const returns =
      file?.archive === null && (inFolder.has(file.id) || file.trashed || file.released);

    const placed = returns
      ? tree.change(file, { parent, name, trashed: false, released: false })
      : tree.create({ isFolder: false, parent, name });

    if (placed.id !== id || (asNewVersions && !current)) {
      tree.addVersion(placed, { from: "Version", version });
    }

    paths.set(placed.id, path);
  }

  yield* removeEmptyFolders(tree, folder.id);

  for (const id of paths.keys()) {
    const file = tree.items.get(id);

    if (file) {
      yield* tree.requireName(file);
    }
  }

  return paths;
});

export const restoreFolder = Effect.fnUntraced(function* (
  tree: LibraryTree,
  folder: TreeItem,
  { id: save, kind }: { readonly id: string; readonly kind: LibraryKind },
) {
  const paths = yield* placeListed(tree, folder, save, { asNewVersions: true });
  tree.touch(folder.id, { paths, kind, saved: true });
});

const showSave = Effect.fnUntraced(function* (tree: LibraryTree, folder: TreeItem, save: string) {
  const paths = yield* placeListed(tree, folder, save, { asNewVersions: false });
  tree.touch(folder.id, { paths });
});

export const moveVersion = Effect.fnUntraced(function* (
  tree: LibraryTree,
  item: TreeItem,
  { version, trashed }: { readonly version: number; readonly trashed: boolean },
) {
  const versions = yield* readVersions(tree, item.id);
  const found = versions.find(({ number }) => number === version);

  if (!found) {
    return yield* refuse({ _tag: "NotFound", id: item.id });
  }

  if (found.trashed === trashed) {
    return yield* refuse({ _tag: "NotInThisState", id: item.id });
  }

  const latest = versions.find((other) => (other.number === version ? !trashed : !other.trashed));

  if (!latest) {
    return yield* refuse({ _tag: "OnlyVersion", id: item.id });
  }

  tree.moveVersion(
    item,
    { number: version, trashed },
    { version: latest.number, versionId: latest.id },
  );

  return item.keepTogether && latest.id !== item.versionId
    ? yield* showSave(tree, item, latest.id)
    : undefined;
});

export const describeItems = Effect.fnUntraced(function* (
  tree: LibraryTree,
  ids: readonly string[],
) {
  yield* tree.load(ids);

  const described = yield* Effect.forEach(Array.dedupe(ids), (id) =>
    Effect.gen(function* () {
      const item = tree.items.get(id);

      return item
        ? {
            id,
            name: labelOf(item),
            files: item.isFolder ? (yield* tree.filesUnder(id)).length : 1,
            path: tree.chainFrom(item.parent).map(labelOf).toReversed(),
          }
        : [];
    }),
  );

  return described.flat();
});
