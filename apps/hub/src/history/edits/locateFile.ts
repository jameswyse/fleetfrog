import { isWithin } from "@fleetfrog/protocol/domain/cloneDestination";

export interface Root {
  readonly path: string;
  readonly repository: string;
}

export interface KnownRoots {
  readonly checkouts: readonly Root[];
  readonly started: readonly Root[];
}

export interface LocatedFile {
  readonly repository: string;
  readonly inside: string;
}

const byDepth = (left: Root, right: Root) => left.path.length - right.path.length;

function rootOf(path: string, { checkouts, started }: KnownRoots) {
  const holding = (roots: readonly Root[]) =>
    roots.filter((root) => isWithin(path, root.path)).toSorted(byDepth);

  const checkout = holding(checkouts).at(-1);

  const goneWorktree = holding(started).find(
    ({ path: folder }) =>
      checkout === undefined ||
      (folder.length > checkout.path.length &&
        folder.slice(checkout.path.length).includes("/worktrees/")),
  );

  return goneWorktree ?? checkout;
}

export function locateFile(path: string, known: KnownRoots): LocatedFile | null {
  const root = rootOf(path, known);

  return root === undefined
    ? null
    : { repository: root.repository, inside: path.slice(root.path.length + 1) };
}

export function foldersAbove(path: string): readonly string[] {
  const parts = path.split("/");

  return parts.slice(2).map((_, index) => parts.slice(0, index + 2).join("/"));
}
