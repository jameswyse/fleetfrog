import { randomUUID } from "node:crypto";

import { freeName, nameFromTitle, nameKey } from "@fleetfrog/protocol/library/libraryNames";

export const unsorted = "Unsorted";

export interface OldItem {
  readonly id: string;
  readonly owner: string;
  readonly project: string | null;
  readonly title: string;
  readonly folder: string | null;
  readonly current: boolean;
}

export interface OldVersion {
  readonly save: string;
  readonly item: string;
  readonly number: number | null;
  readonly kind: string | null;
  readonly lead: number | null;
  readonly trashed: boolean;
}

export interface OldFile {
  readonly save: string;
  readonly position: number;
  readonly path: string;
  readonly sha256: string | null;
  readonly missing: boolean;
}

interface PlannedItem {
  readonly id: string;
  readonly owner: string;
  readonly parent: string | null;
  readonly project: string | null;
  readonly name: string | null;
  readonly name_key: string | null;
  readonly is_folder: boolean;
  readonly keep_together: boolean;
  readonly released: boolean;
  readonly left_out: boolean;
  readonly item: string;
  readonly changed: string | null;
  last_version: number | null;
}

export interface PlannedVersion {
  readonly id: string;
  readonly item: string;
  readonly change: string;
  readonly number: number;
  readonly path: string;
  readonly save: string;
  readonly position: number;
  released: boolean;
  missing: boolean;
}

export interface TreePlan {
  readonly items: PlannedItem[];
  readonly folderVersions: Array<{ readonly id: string; readonly item: string }>;
  readonly fileVersions: PlannedVersion[];
  readonly folderFiles: Array<{
    readonly version: string;
    readonly position: number;
    readonly path: string;
    readonly file: string;
    readonly file_version: string;
  }>;
  readonly storedFiles: Array<{
    readonly version: string;
    readonly save: string;
    readonly path: string;
  }>;
  readonly opensTo: Array<{ readonly folder: string; readonly file: string }>;
}

type SavedVersion = OldVersion & { readonly number: number; readonly files: readonly OldFile[] };

function planner() {
  const plan: TreePlan = {
    items: [],
    folderVersions: [],
    fileVersions: [],
    folderFiles: [],
    storedFiles: [],
    opensTo: [],
  };

  const names = new Map<string, Set<string>>();

  const namesIn = (parent: string) => {
    const taken = names.get(parent) ?? new Set<string>();
    names.set(parent, taken);

    return taken;
  };

  const add = (
    item: Pick<PlannedItem, "id" | "owner" | "parent" | "item"> & Partial<PlannedItem>,
  ) => {
    const planned = {
      project: null,
      name: null,
      is_folder: false,
      keep_together: false,
      released: false,
      left_out: false,
      changed: null,
      last_version: null,
      ...item,
      name_key: item.name ? nameKey(item.name) : null,
    };

    plan.items.push(planned);

    return planned;
  };

  return { plan, namesIn, add };
}

type Planner = ReturnType<typeof planner>;

function planFolders({ namesIn, add }: Planner, items: readonly OldItem[]) {
  const folders = new Map<string, string>();

  const folder = (key: string, make: (id: string) => void) => {
    const id = folders.get(key) ?? randomUUID();

    if (!folders.has(key)) {
      folders.set(key, id);
      make(id);
    }

    return id;
  };

  return new Map(
    items.map(({ id: item, owner, project, folder: named }) => {
      if (project === null) {
        const parent = folder(JSON.stringify([owner]), (id) => {
          add({ id, owner, parent: null, name: unsorted, is_folder: true, item });
        });

        return [item, parent];
      }

      const home = folder(JSON.stringify([owner, project]), (id) => {
        add({ id, owner, parent: null, project, is_folder: true, item });
      });

      if (named === null) {
        return [item, home];
      }

      const parent = folder(JSON.stringify([owner, project, named.toLowerCase()]), (id) => {
        const taken = namesIn(home);
        const name = freeName(nameFromTitle(named, null), { taken, folder: true });
        taken.add(nameKey(name));
        add({ id, owner, parent: home, name, is_folder: true, item });
      });

      return [item, parent];
    }),
  );
}

function planContents(
  { plan, add }: Planner,
  { id: item, owner }: OldItem,
  versions: readonly SavedVersion[],
) {
  const shown = versions.findLast(({ trashed }) => !trashed) ?? versions.at(-1);

  const files = new Map<
    string,
    { id: string; versions: PlannedVersion[]; sha256: string | null }
  >();

  const keptBy = new Set<PlannedVersion>();

  for (const version of versions) {
    plan.folderVersions.push({ id: version.save, item });

    for (const { position, path, sha256, missing } of version.files) {
      const key = nameKey(path);
      const file = files.get(key) ?? { id: randomUUID(), versions: [], sha256: null };
      files.set(key, file);
      let planned = file.versions.at(-1);

      if (planned === undefined || file.sha256 !== sha256) {
        planned = {
          id: randomUUID(),
          item: file.id,
          change: version.save,
          number: file.versions.length + 1,
          path,
          save: version.save,
          position,
          released: true,
          missing: true,
        };
        file.versions.push(planned);
        file.sha256 = sha256;
        plan.fileVersions.push(planned);
      }

      planned.missing &&= missing;

      if (!version.trashed) {
        keptBy.add(planned);
      }

      plan.folderFiles.push({
        version: version.save,
        position,
        path,
        file: file.id,
        file_version: planned.id,
      });
      plan.storedFiles.push({ version: planned.id, save: version.save, path });
    }
  }

  for (const planned of keptBy) {
    planned.released = false;
  }

  const folders = new Map([["", item]]);

  const folderAt = (path: string, segments: readonly string[]): string => {
    const key = nameKey(path);
    const existing = folders.get(key);

    if (existing !== undefined) {
      return existing;
    }

    const parent = folderAt(segments.slice(0, -1).join("/"), segments.slice(0, -1));
    const id = randomUUID();
    folders.set(key, id);
    add({ id, owner, parent, name: segments.at(-1) ?? path, is_folder: true, item });

    return id;
  };

  const current = new Map(shown?.files.map((file) => [nameKey(file.path), file]));

  for (const [key, { id, versions: planned }] of files) {
    const last = planned.at(-1);
    const lastKept = planned.findLast(({ released }) => !released);
    const path = current.get(key)?.path ?? last?.path ?? key;
    const segments = path.split("/");
    const inTree = current.has(key);

    add({
      id,
      owner,
      parent: inTree ? folderAt(segments.slice(0, -1).join("/"), segments.slice(0, -1)) : null,
      name: segments.at(-1) ?? path,
      released: !inTree,
      left_out: !inTree && lastKept !== undefined,
      item,
      changed: (lastKept ?? last)?.change ?? null,
      last_version: planned.length,
    });

    if (inTree && shown?.kind === "website" && current.get(key)?.position === shown.lead) {
      plan.opensTo.push({ folder: item, file: id });
    }
  }
}

export function planTree(
  items: readonly OldItem[],
  versions: readonly OldVersion[],
  files: readonly OldFile[],
) {
  const planning = planner();
  const { plan, namesIn, add } = planning;
  const parents = planFolders(planning, items);
  const versionsOf = Map.groupBy(versions, ({ item }) => item);
  const filesOf = Map.groupBy(files, ({ save }) => save);

  for (const item of items) {
    const all = versionsOf.get(item.id) ?? [];
    const parent = parents.get(item.id) ?? null;
    const together = all.some(({ save }) => (filesOf.get(save)?.length ?? 0) > 1);

    const saved = all
      .flatMap((version) =>
        version.number === null
          ? []
          : [{ ...version, number: version.number, files: filesOf.get(version.save) ?? [] }],
      )
      .toSorted((a, b) => a.number - b.number);

    const shown = saved.findLast(({ trashed }) => !trashed) ?? saved.at(-1);
    const wanted = nameFromTitle(item.title, together ? null : (shown?.files[0]?.path ?? null));
    const taken = namesIn(parent ?? "");
    const name = item.current ? freeName(wanted, { taken, folder: together }) : wanted;

    if (item.current) {
      taken.add(nameKey(name));
    }

    add({
      id: item.id,
      owner: item.owner,
      parent,
      name,
      is_folder: together,
      keep_together: together,
      item: item.id,
      changed: shown?.save ?? null,
    });

    if (together) {
      planContents(planning, item, saved);
    } else {
      for (const { save, number, files: only } of saved) {
        for (const { position, path, missing } of only) {
          plan.fileVersions.push({
            id: save,
            item: item.id,
            change: save,
            number,
            path,
            save,
            position,
            released: false,
            missing,
          });
          plan.storedFiles.push({ version: save, save, path });
        }
      }
    }
  }

  return plan;
}
