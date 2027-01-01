import { Equal } from "effect";

import { LibraryTrash, type LibraryTarget } from "@fleetfrog/protocol/library/libraryItem";

export const TrashedEntry = LibraryTrash.value;
export type TrashedEntry = typeof TrashedEntry.Type;

export const targetOf = ({ item, version }: TrashedEntry): LibraryTarget => ({ item, version });

export const targetKey = ({ item, version }: LibraryTarget) => `${item}-${version ?? "item"}`;

export const targetName = ({ title, version }: TrashedEntry) =>
  version === null ? title : `version ${version} of ${title}`;

const listed = (entry: TrashedEntry) => ({ ...entry, usedByOtherVersions: null });

export const findUnchanged = (entries: readonly TrashedEntry[], chosen: TrashedEntry) =>
  entries.find((entry) => Equal.equals(listed(entry), listed(chosen)));
