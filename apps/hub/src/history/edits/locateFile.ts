type Repositories = ReadonlyMap<string, string>;

export interface KnownRoots {
  readonly checkouts: Repositories;
  readonly started: Repositories;
}

export interface LocatedFile {
  readonly repository: string;
  readonly inside: string;
}

export function foldersAbove(path: string): readonly string[] {
  const parts = path.split("/");

  return parts.slice(2).map((_, index) => parts.slice(0, index + 2).join("/"));
}

export function locateFile(path: string, { checkouts, started }: KnownRoots): LocatedFile | null {
  const folders = foldersAbove(path);
  const checkout = folders.findLast((folder) => checkouts.has(folder));

  const goneWorktree = folders.find(
    (folder) =>
      started.has(folder) &&
      (checkout === undefined ||
        (folder.length > checkout.length && folder.slice(checkout.length).includes("/worktrees/"))),
  );

  const root = goneWorktree ?? checkout;

  const repository =
    goneWorktree === undefined ? checkouts.get(checkout ?? "") : started.get(goneWorktree);

  return root === undefined || repository === undefined
    ? null
    : { repository, inside: path.slice(root.length + 1) };
}
