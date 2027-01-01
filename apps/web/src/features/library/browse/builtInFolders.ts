import { Archive, Folders, Trash2, type IconNode } from "lucide";

import { AppRoute, libraryTrashHref } from "#/app/routes.ts";

import type { LibraryEntry } from "@fleetfrog/protocol/library/libraryEntries";

interface BuiltInFolder {
  readonly name: string;
  readonly icon: IconNode;
  readonly holds: string;
  readonly href: string;
}

export const builtInFolders = {
  projects: {
    name: "Projects",
    icon: Folders,
    holds: "project",
    href: AppRoute.Library.href({ search: { browse: "projects" } }),
  },
  archive: {
    name: "Archive",
    icon: Archive,
    holds: "item",
    href: AppRoute.Library.href({ search: { archived: true } }),
  },
  trash: { name: "Trash", icon: Trash2, holds: "item", href: libraryTrashHref },
} satisfies Record<string, BuiltInFolder>;
type BuiltInId = keyof typeof builtInFolders;

export type Shelf = Exclude<BuiltInId, "projects">;

const isBuiltIn = (id: string): id is BuiltInId => Object.hasOwn(builtInFolders, id);

export const builtInFolder = ({ id }: { readonly id: string }): BuiltInFolder | null =>
  isBuiltIn(id) ? builtInFolders[id] : null;

export const builtInEntry = (id: BuiltInId, count: number, changedAt = ""): LibraryEntry => ({
  id,
  name: builtInFolders[id].name,
  path: [],
  description: null,
  pinned: false,
  opened: null,
  changedAt,
  contents: null,
  folder: { files: count, archived: 0, opensTo: null, keepTogether: false },
  project: null,
  parent: null,
});
