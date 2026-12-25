import { isText } from "@fleetfrog/protocol/library/libraryFiles";

import type { LibraryItem } from "@fleetfrog/protocol/library/libraryItem";

export type SavedFile = LibraryItem["shown"]["files"][number];

export type FileChange =
  | { readonly kind: "added"; readonly file: SavedFile }
  | { readonly kind: "removed"; readonly file: SavedFile }
  | { readonly kind: "changed"; readonly before: SavedFile; readonly after: SavedFile }
  | {
      readonly kind: "unknown";
      readonly file: SavedFile;
      readonly savedIn: "from" | "to";
      readonly missing: "from" | "to" | "both";
    };

type Files = ReadonlyArray<SavedFile>;

export const hasLines = ({ mediaType }: SavedFile) =>
  isText(mediaType) && !mediaType.startsWith("image/");

const isRename = (before: SavedFile, after: SavedFile) =>
  !before.missing &&
  !after.missing &&
  (before.sha256 === after.sha256 || (hasLines(before) && hasLines(after)));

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
      return [
        file.missing
          ? { kind: "unknown", file, savedIn: "to", missing: "to" }
          : { kind: "added", file },
      ];
    }

    if (earlier.missing) {
      return [{ kind: "unknown", file, savedIn: "to", missing: file.missing ? "both" : "from" }];
    }

    if (file.missing) {
      return [{ kind: "unknown", file: earlier, savedIn: "from", missing: "to" }];
    }

    return earlier.sha256 === file.sha256 && earlier.path === file.path
      ? []
      : [{ kind: "changed", before: earlier, after: file }];
  });

  const gone = removed.map((file): FileChange =>
    file.missing
      ? { kind: "unknown", file, savedIn: "from", missing: "from" }
      : { kind: "removed", file },
  );

  return {
    changes: [...changes, ...gone],
    unchanged: after.length - changes.length,
  };
}
