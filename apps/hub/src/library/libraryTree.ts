import { randomUUID } from "node:crypto";

import { Effect, Schema, Struct } from "effect";
import { SqlClient } from "effect/sql";

import { LibraryRefused, type LibraryRefusal } from "@fleetfrog/protocol/library/libraryChanges";
import { nameKey } from "@fleetfrog/protocol/library/libraryNames";

import { selectedProjectsExist } from "../projects/projectAccess.ts";

import type { Statement } from "effect/sql";

import type { UserId } from "@fleetfrog/protocol/domain/user";
import type { LibraryPlace } from "@fleetfrog/protocol/library/libraryEntries";
import type { LibraryKind } from "@fleetfrog/protocol/library/libraryFiles";

const Archive = Schema.Struct({
  id: Schema.String,
  by: Schema.NullOr(Schema.String),
  reason: Schema.NullOr(Schema.String),
  replacement: Schema.NullOr(Schema.String),
});

const state = {
  parent: Schema.NullOr(Schema.String),
  name: Schema.NullOr(Schema.String),
  description: Schema.NullOr(Schema.String),
  icon: Schema.NullOr(Schema.String),
  pinned: Schema.Boolean,
  keepTogether: Schema.Boolean,
  opensTo: Schema.NullOr(Schema.String),
  archive: Schema.NullOr(Archive),
  trashed: Schema.Boolean,
  released: Schema.Boolean,
  leftOutOf: Schema.NullOr(Schema.String),
};

export const ItemState = Schema.Struct({ ...state, pageStorage: Schema.String }).mapFields(
  Struct.map(Schema.optionalKey),
);
export type ItemState = typeof ItemState.Type;

const TreeItem = Schema.Struct({
  ...state,
  pageStorage: Schema.optionalKey(Schema.String),
  id: Schema.String,
  isFolder: Schema.Boolean,
  project: Schema.NullOr(Schema.String),
  projectName: Schema.NullOr(Schema.String),
  version: Schema.NullOr(Schema.Int),
  versionId: Schema.NullOr(Schema.String),
  lastFolder: Schema.NullOr(Schema.String),
});
export type TreeItem = typeof TreeItem.Type;

const decodeItems = Schema.decodeUnknownEffect(Schema.Array(TreeItem));
const decodeIds = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ id: Schema.String })));

export type Contents =
  | { readonly from: "Upload"; readonly position: number; readonly kind?: LibraryKind }
  | {
      readonly from: "Version";
      readonly copiedFor?: string | undefined;
      readonly version: string;
      readonly path?: string;
      readonly kind?: LibraryKind;
    };

interface FolderSave {
  readonly paths?: ReadonlyMap<string, string>;
  readonly kind?: LibraryKind;
  readonly saved?: true;
}

export const refuse = (reason: LibraryRefusal) => Effect.fail(new LibraryRefused({ reason }));

export const labelOf = ({ name, projectName }: TreeItem) => name ?? projectName ?? "";

const isCurrentItself = ({ archive, trashed, released }: TreeItem) =>
  archive === null && !trashed && !released;

const placing = ["parent", "name", "archive", "trashed", "released", "keepTogether"] as const;

const nameAt = (parent: string | null, name: string) => `${parent ?? ""}/${nameKey(name)}`;

function keepSet<Key>(sets: Map<Key, Set<string>>, key: Key) {
  const found = sets.get(key) ?? new Set<string>();
  sets.set(key, found);

  return found;
}

export const lockLibrary = Effect.fnUntraced(function* (owner: UserId) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`select pg_advisory_xact_lock(hashtextextended(${`library tree ${owner}`},0))`;
});

export const openTree = Effect.fnUntraced(function* (owner: UserId) {
  const sql = yield* SqlClient.SqlClient;
  const items = new Map<string, TreeItem>();
  const originals = new Map<string, TreeItem | null>();
  const inside = new Map<string | null, Set<string>>();
  const named = new Map<string, Set<string>>();
  const filled = new Set<string>();
  const kept = new Map<string, FolderSave>();
  const versions = new Map<string, Contents>();
  const pictures = new Map<string, Uint8Array>();
  const versionsFlipped = new Map<string, Map<number, boolean>>();
  const shownAgain = new Set<string>();
  yield* lockLibrary(owner);

  const index = (item: TreeItem) => {
    items.set(item.id, item);
    keepSet(inside, item.parent).add(item.id);

    if (item.name !== null && isCurrentItself(item)) {
      keepSet(named, nameAt(item.parent, item.name)).add(item.id);
    }
  };

  const unindex = (item: TreeItem) => {
    items.delete(item.id);
    inside.get(item.parent)?.delete(item.id);

    if (item.name !== null) {
      named.get(nameAt(item.parent, item.name))?.delete(item.id);
    }
  };

  const read = Effect.fnUntraced(function* (chosen: Statement.Fragment) {
    const found = yield* sql`select i.id,i.is_folder as "isFolder",i.parent_id as parent,
        i.project_id as project,p.saved::json->>'name' as "projectName",i.name,i.description,
        i.icon,i.pinned,i.keep_together as "keepTogether",i.opens_to as "opensTo",
        case when a.item_id is not null then json_build_object('id',a.id,'by',a.archived_by,
          'reason',a.reason,'replacement',a.replaced_by) end as archive,
        i.trashed_at is not null as trashed,i.released,i.last_folder as "lastFolder",
        i.left_out_of as "leftOutOf",
        v.number as version,v.id as "versionId"
      from library_items i
        left join lateral (select id,number from library_versions
          where item_id=i.id and trashed_at is null and not released
          order by number desc limit 1) v on true
        left join projects p on p.owner=i.owner and p.project_id=i.project_id
        left join library_archives a on a.item_id=i.id
      where i.owner=${owner} and ${chosen}`.pipe(Effect.flatMap(decodeItems));

    for (const item of found) {
      if (!items.has(item.id) && !originals.has(item.id)) {
        index(item);
      }
    }
  });

  yield* read(sql`i.is_folder`);

  const load = Effect.fnUntraced(function* (ids: readonly string[]) {
    const wanted = ids.filter((id) => !items.has(id) && !originals.has(id));

    if (wanted.length > 0) {
      yield* read(sql`i.id=any(${wanted}::uuid[])`);
    }
  });

  const loadInside = Effect.fnUntraced(function* (folders: readonly string[]) {
    const wanted = folders.filter((id) => !filled.has(id));

    if (wanted.length > 0) {
      yield* read(sql`not i.is_folder and i.parent_id=any(${wanted}::uuid[])`);
    }

    for (const id of wanted) {
      filled.add(id);
    }
  });

  const children = (folder: string | null) =>
    [...(inside.get(folder) ?? [])].flatMap((id) => items.get(id) ?? []);

  const foldersFrom = (folder: string): readonly string[] => [
    folder,
    ...children(folder)
      .filter((child) => child.isFolder && isCurrentItself(child))
      .flatMap(({ id }) => foldersFrom(id)),
  ];

  const filesUnder = Effect.fnUntraced(function* (folder: string) {
    const folders = foldersFrom(folder);
    yield* loadInside(folders);

    return folders.flatMap((id) =>
      children(id).filter((child) => !child.isFolder && isCurrentItself(child)),
    );
  });

  const chainFrom = (id: string | null) => {
    const chain: TreeItem[] = [];
    let item = id === null ? undefined : items.get(id);

    while (item && !chain.includes(item)) {
      chain.push(item);
      item = item.parent === null ? undefined : items.get(item.parent);
    }

    return chain;
  };

  const stateOf = (id: string) => {
    const chain = chainFrom(id);

    if (chain.some(({ trashed, released }) => trashed || released)) {
      return "Trashed" as const;
    }

    return chain.some(({ archive }) => archive !== null) ? ("Archived" as const) : "Current";
  };

  const keptAbove = (id: string | null) => chainFrom(id).find(({ keepTogether }) => keepTogether);

  const touch = (id: string, save: FolderSave = {}) => {
    const folder = keptAbove(id);

    if (folder) {
      kept.set(folder.id, { ...kept.get(folder.id), ...save });
    }

    return folder;
  };

  const expect = (id: string) => {
    const item = items.get(id);

    if (!item) {
      throw new Error("A Library change used an item that isn't loaded.");
    }

    return item;
  };

  const create = (
    item: Pick<TreeItem, "isFolder" | "parent" | "name"> &
      Partial<Omit<TreeItem, "version" | "versionId">>,
  ) => {
    const created: TreeItem = {
      id: randomUUID(),
      project: null,
      projectName: null,
      description: null,
      icon: null,
      pinned: false,
      keepTogether: false,
      opensTo: null,
      archive: null,
      trashed: false,
      released: false,
      version: null,
      versionId: null,
      lastFolder: null,
      leftOutOf: null,
      ...item,
    };

    originals.set(created.id, null);
    index(created);
    touch(created.id);

    return created;
  };

  const change = ({ id }: TreeItem, patch: ItemState) => {
    const item = expect(id);
    const places = placing.some((field) => patch[field] !== undefined);

    if (!originals.has(item.id)) {
      originals.set(item.id, item);
    }

    if (places) {
      touch(item.id);
    }

    const left = patch.parent === null && item.parent !== null;

    const changed = {
      ...item,
      ...patch,
      ...(left && { lastFolder: keptAbove(item.parent)?.id ?? item.parent }),
      ...(patch.trashed !== undefined && { leftOutOf: patch.leftOutOf ?? null }),
    };

    unindex(item);
    index(changed);

    if (places) {
      touch(item.id);
    }

    if (changed.keepTogether && changed.opensTo !== item.opensTo) {
      touch(id, { saved: true });
    }

    return changed;
  };

  const removeFolder = (folder: TreeItem) => {
    touch(folder.id);

    if (!originals.has(folder.id)) {
      originals.set(folder.id, folder);
    }

    unindex(folder);
  };

  const holderOf = Effect.fnUntraced(function* (parent: string | null, name: string) {
    if (parent !== null) {
      yield* loadInside([parent]);
    }

    return [...(named.get(nameAt(parent, name)) ?? [])].flatMap((id) => items.get(id) ?? []);
  });

  const requireName = Effect.fnUntraced(function* ({ id, parent, name }: TreeItem) {
    const [holder] =
      name === null ? [] : (yield* holderOf(parent, name)).filter((other) => other.id !== id);

    return yield* holder
      ? refuse({
          _tag: "NameTaken",
          id: holder.id,
          name: labelOf(holder),
          folder: holder.isFolder,
          version: holder.version,
          description: holder.description,
        })
      : Effect.void;
  });

  const takenIn = Effect.fnUntraced(function* (parent: string | null, except?: string) {
    if (parent !== null) {
      yield* loadInside([parent]);
    }

    return new Set(
      children(parent).flatMap((child) =>
        child.name !== null && child.id !== except && isCurrentItself(child)
          ? [nameKey(child.name)]
          : [],
      ),
    );
  });

  const find = Effect.fnUntraced(function* (id: string) {
    yield* load([id]);

    return items.get(id);
  });

  const need = Effect.fnUntraced(function* (id: string) {
    const item = yield* find(id);

    return item && !item.released ? item : yield* refuse({ _tag: "NotFound", id });
  });

  const needCurrent = Effect.fnUntraced(function* (id: string) {
    const item = yield* need(id);

    return stateOf(id) === "Current" ? item : yield* refuse({ _tag: "NotInThisState", id });
  });

  const projectFolder = Effect.fnUntraced(function* (project: string) {
    const found = children(null).find((folder) => folder.project === project);

    if (found) {
      return found;
    }

    if (!(yield* selectedProjectsExist(owner, [project]))) {
      return yield* refuse({ _tag: "NotFound", id: project });
    }

    const [saved] = yield* sql`select saved::json->>'name' as name from projects
      where owner=${owner} and project_id=${project}`.pipe(
      Effect.flatMap(
        Schema.decodeUnknownEffect(
          Schema.Tuple([Schema.Struct({ name: Schema.NullOr(Schema.String) })]),
        ),
      ),
    );

    return create({
      isFolder: true,
      parent: null,
      name: null,
      project,
      projectName: saved.name,
    });
  });

  const folderAt = Effect.fnUntraced(function* (place: LibraryPlace) {
    if ("project" in place) {
      return yield* projectFolder(place.project);
    }

    const folder = yield* need(place.folder);

    if (!folder.isFolder) {
      return yield* refuse({ _tag: "NotFound", id: place.folder });
    }

    return stateOf(folder.id) === "Current"
      ? folder
      : yield* refuse({ _tag: "FolderGone", id: folder.id });
  });

  return {
    owner,
    items,
    originals,
    kept,
    versions,
    pictures,
    load,
    find,
    need,
    needCurrent,
    loadInside,
    children,
    foldersFrom,
    filesUnder,
    chainFrom,
    stateOf,
    keptAbove,
    touch,
    create,
    change,
    removeFolder,
    requireName,
    takenIn,
    holderOf,
    projectFolder,
    folderAt,
    versionsFlipped,
    shownAgain,
    flipVersion: (
      { id }: TreeItem,
      { number, trashed }: { readonly number: number; readonly trashed: boolean },
      latest: Pick<TreeItem, "version" | "versionId">,
    ) => {
      const item = expect(id);
      const moved = versionsFlipped.get(item.id) ?? new Map<number, boolean>();
      versionsFlipped.set(item.id, moved.set(number, trashed));
      items.set(item.id, { ...item, ...latest });
      touch(item.id);
    },
    withPageStorage: Effect.fnUntraced(function* (item: TreeItem) {
      if (item.pageStorage !== undefined) {
        return item;
      }

      const [{ pageStorage }] = yield* sql`select page_storage as "pageStorage"
        from library_items where id=${item.id} for update`.pipe(
        Effect.flatMap(
          Schema.decodeUnknownEffect(Schema.Tuple([Schema.Struct({ pageStorage: Schema.String })])),
        ),
      );

      const original = originals.get(item.id);

      if (original) {
        originals.set(item.id, { ...original, pageStorage });
      }

      const loaded = { ...item, pageStorage };
      items.set(item.id, loaded);

      return loaded;
    }),
    addVersion: (item: TreeItem, contents: Contents) => {
      versions.set(item.id, contents);
      touch(item.id);
    },
  };
});
export type LibraryTree = Effect.Success<ReturnType<typeof openTree>>;

export const findRecorded = Effect.fnUntraced(function* (folders: readonly string[]) {
  const sql = yield* SqlClient.SqlClient;

  const found = yield* sql`select id from unnest(${folders}::uuid[]) f(id)
    where exists (select 1 from library_comments where item_id=f.id)
      or exists (select 1 from library_versions where item_id=f.id)`.pipe(
    Effect.flatMap(decodeIds),
  );

  return new Set(found.map(({ id }) => id));
});

export const projectAbove = (tree: LibraryTree, id: string | null) =>
  tree.chainFrom(id).find(({ project }) => project !== null)?.project ?? null;
