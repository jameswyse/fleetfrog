import { LibraryTrash, type LibraryTarget } from "@fleetfrog/protocol/library/libraryItem";

export const TrashedEntry = LibraryTrash.value;
export type TrashedEntry = typeof TrashedEntry.Type;

export const targetOf = ({ item, version }: TrashedEntry): LibraryTarget => ({ item, version });

export const targetKey = ({ item, version }: LibraryTarget) => `${item}-${version ?? "item"}`;

export const targetName = ({ title, version }: TrashedEntry) =>
  version === null ? title : `version ${version} of ${title}`;

export const findTrashed = (entries: readonly TrashedEntry[], chosen: TrashedEntry) =>
  entries.find(
    (entry) => targetKey(entry) === targetKey(chosen) && entry.trashedAt === chosen.trashedAt,
  );
