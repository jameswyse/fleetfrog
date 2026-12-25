import { isText } from "@fleetfrog/protocol/library/libraryFiles";

import type { LibraryItem } from "@fleetfrog/protocol/library/libraryItem";

export type SavedFile = LibraryItem["shown"]["files"][number];

export type FileChange =
  | { readonly kind: "added"; readonly file: SavedFile }
  | { readonly kind: "removed"; readonly file: SavedFile }
  | { readonly kind: "changed"; readonly before: SavedFile; readonly after: SavedFile }
  | { readonly kind: "unknown"; readonly before: SavedFile; readonly after: SavedFile };

type Files = ReadonlyArray<SavedFile>;

export const hasLines = ({ mediaType }: SavedFile) =>
  isText(mediaType) && !mediaType.startsWith("image/");

const isRename = (before: SavedFile, after: SavedFile) =>
  before.sha256 === after.sha256 || (hasLines(before) && hasLines(after));

export function compareFiles(before: Files, after: Files) {
  const old = new Map(before.map((file) => [file.path, file]));
  const kept = new Set(after.map(({ path }) => path));
  const added = after.filter(({ path }) => !old.has(path));
  const removed = before.filter(({ path }) => !kept.has(path));
  const [newFile] = added;
  const [oldFile] = removed;

  if (added.length === 1 && removed.length === 1 && newFile && oldFile) {
    if (isRename(oldFile, newFile)) {
      old.set(newFile.path, oldFile);
      removed.pop();
    }
  }

  const changes = after.flatMap((file): ReadonlyArray<FileChange> => {
    const earlier = old.get(file.path);

    if (earlier === undefined) {
      return [{ kind: "added", file }];
    }

    if (earlier.missing || file.missing) {
      return [{ kind: "unknown", before: earlier, after: file }];
    }

    return earlier.sha256 === file.sha256 && earlier.path === file.path
      ? []
      : [{ kind: "changed", before: earlier, after: file }];
  });

  return {
    changes: [...changes, ...removed.map((file) => ({ kind: "removed" as const, file }))],
    unchanged: after.length - changes.length,
  };
}
