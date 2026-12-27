import type { LibrarySearch } from "../libraryView.ts";

export function renamedFolders(folders: LibrarySearch["folders"], folder: string, name: string) {
  return (folders ?? []).map((value) =>
    value?.toLowerCase() === folder.toLowerCase() ? name : value,
  );
}
