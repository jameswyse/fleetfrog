import type { LibraryItem } from "@fleetfrog/protocol/library/libraryItem";

export type SavedFile = LibraryItem["shown"]["files"][number];

export type FileChange =
  | { readonly kind: "added"; readonly file: SavedFile }
  | { readonly kind: "removed"; readonly file: SavedFile }
  | { readonly kind: "changed"; readonly before: SavedFile; readonly after: SavedFile };

type Files = ReadonlyArray<SavedFile>;

const without = (files: Files, others: Files) => {
  const paths = new Set(others.map(({ path }) => path));

  return files.filter(({ path }) => !paths.has(path));
};

export function compareFiles(before: Files, after: Files) {
  const old = new Map(before.map((file) => [file.path, file]));
  const added = without(after, before);
  const removed = without(before, after);
  const [newOne, ...otherAdded] = added;
  const [oldOne, ...otherRemoved] = removed;

  const renamed =
    newOne?.mediaType === oldOne?.mediaType && otherAdded.length === 0 && otherRemoved.length === 0;

  if (renamed && newOne && oldOne) {
    old.set(newOne.path, oldOne);
  }

  const changes: Array<FileChange> = after.flatMap((file): ReadonlyArray<FileChange> => {
    const earlier = old.get(file.path);

    if (earlier === undefined) {
      return [{ kind: "added", file }];
    }

    return earlier.sha256 === file.sha256 && earlier.path === file.path
      ? []
      : [{ kind: "changed", before: earlier, after: file }];
  });

  const unchanged = after.length - changes.length;

  if (!renamed) {
    changes.push(...removed.map((file) => ({ kind: "removed" as const, file })));
  }

  return { changes, unchanged };
}
