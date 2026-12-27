import { Option } from "effect";

import { machineLabel } from "./fleet.ts";
import { remoteKey } from "./repositoryIdentity.ts";

import type { DiscoveryRoot, Machine, Repository } from "./fleet.ts";

function stripTrailingSlashes(path: string) {
  let end = path.length;

  while (end > 0 && path[end - 1] === "/") {
    end--;
  }

  return path.slice(0, end);
}

export function expandHome(path: string, home: string): string {
  if (path === "~") {
    return home;
  }

  return path.startsWith("~/") ? `${stripTrailingSlashes(home)}${path.slice(1)}` : path;
}

function stripTrailingSlashesExceptRoot(path: string) {
  return path === "/" ? path : stripTrailingSlashes(path);
}

function isBelow(path: string, folder: string) {
  const prefix = folder === "/" ? "/" : `${folder}/`;

  return path.startsWith(prefix) && path.length > prefix.length;
}

export function isWithin(path: string, folder: string): boolean {
  const normalised = stripTrailingSlashesExceptRoot(folder);

  return path === normalised || isBelow(path, normalised);
}

export function homeRelative(path: string, home: string): string | null {
  const normalisedHome = stripTrailingSlashesExceptRoot(home);

  return isBelow(path, normalisedHome) ? `~${path.slice(normalisedHome.length)}` : null;
}

export type FolderPathCheck =
  | { readonly _tag: "Valid"; readonly path: string }
  | { readonly _tag: "NotAbsolute" }
  | { readonly _tag: "Hidden" };

export function checkFolderPath(options: {
  readonly path: string;
  readonly home: string;
}): FolderPathCheck {
  const path = stripTrailingSlashesExceptRoot(expandHome(options.path.trim(), options.home));

  if (!path.startsWith("/")) {
    return { _tag: "NotAbsolute" };
  }

  return path
    .split("/")
    .slice(1)
    .some((segment) => segment === "" || segment.startsWith("."))
    ? { _tag: "Hidden" }
    : { _tag: "Valid", path };
}

type DestinationCheck =
  | { readonly _tag: "Valid"; readonly path: string; readonly root: string }
  | { readonly _tag: "NotAbsolute" }
  | { readonly _tag: "Hidden" }
  | { readonly _tag: "OutsideRoots" }
  | { readonly _tag: "InArchive" };

export function checkCloneDestination(options: {
  readonly destination: string;
  readonly home: string;
  readonly roots: ReadonlyArray<string>;
  readonly archive: string | null;
}): DestinationCheck {
  const folder = checkFolderPath({ path: options.destination, home: options.home });

  if (folder._tag !== "Valid") {
    return folder;
  }

  const { path } = folder;

  const root = options.roots.find((candidate) =>
    isBelow(path, stripTrailingSlashesExceptRoot(expandHome(candidate, options.home))),
  );

  if (root === undefined) {
    return { _tag: "OutsideRoots" };
  }

  return options.archive !== null && isWithin(path, expandHome(options.archive, options.home))
    ? { _tag: "InArchive" }
    : { _tag: "Valid", path, root };
}

function mostCommon(values: ReadonlyArray<string>) {
  const counts = new Map<string, number>();

  for (const value of values) {
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }

  return [...counts].toSorted(([, left], [, right]) => right - left)[0]?.[0];
}

export function cloneSource({
  key,
  checkouts,
}: Pick<Repository, "key" | "checkouts">): string | undefined {
  return mostCommon(
    checkouts.flatMap(({ checkout: { originUrl } }) =>
      originUrl !== null && Option.contains(remoteKey(originUrl), key) ? [originUrl] : [],
    ),
  );
}

export function suggestCloneDestination(options: {
  readonly repository: Repository;
  readonly target: Machine;
  readonly machines: ReadonlyArray<Machine>;
  readonly occupied: ReadonlySet<string>;
}): { readonly destination: string; readonly root: DiscoveryRoot } | null {
  const { repository, target } = options;
  const roots = target.discoveryRoots;
  const homes = new Map(options.machines.map(({ id, info }) => [id, info.homeDirectory]));

  const mirrored = mostCommon(
    repository.checkouts.flatMap(({ machineId, checkout }) => {
      const home = homes.get(machineId);

      const relative =
        machineId === target.id || checkout.worktree._tag !== "Main" || home === undefined
          ? null
          : homeRelative(checkout.path, home);

      return relative === null ? [] : [relative];
    }),
  );

  const rootOf = (destination: string) => {
    const check = checkCloneDestination({
      destination,
      home: target.info.homeDirectory,
      roots: roots.map(({ path }) => path),
      archive: target.archiveFolder,
    });

    return check._tag === "Valid" && !options.occupied.has(check.path)
      ? roots.find(({ path }) => path === check.root)
      : undefined;
  };

  const mirroredRoot = mirrored === undefined ? undefined : rootOf(mirrored);

  if (mirrored !== undefined && mirroredRoot !== undefined) {
    return { destination: mirrored, root: mirroredRoot };
  }

  const [defaultRoot] = roots;
  const folderName = repository.name.startsWith(".") ? `repo${repository.name}` : repository.name;

  return defaultRoot === undefined
    ? null
    : {
        destination: `${stripTrailingSlashesExceptRoot(defaultRoot.path)}/${folderName}`,
        root: defaultRoot,
      };
}

export function checkoutPaths(
  repositories: ReadonlyArray<Repository>,
  machineId: Machine["id"],
): ReadonlySet<string> {
  return new Set(
    repositories.flatMap(({ checkouts }) =>
      checkouts
        .filter((entry) => entry.machineId === machineId)
        .map(({ checkout }) => checkout.path),
    ),
  );
}

const destinationHints = {
  NotAbsolute: "Enter a full path, or one starting with ~.",
  Hidden: "Choose a folder that isn't hidden and has no . or .. in its path.",
  OutsideRoots: "Choose a folder inside one of this machine's repository folders.",
  InArchive: "Choose a folder outside the Archive folder.",
} as const;

export function validateCloneDestination(options: {
  readonly destination: string;
  readonly machine: Machine;
  readonly repositories: ReadonlyArray<Repository>;
}): { readonly problem: string; readonly unavailable?: boolean } | { readonly path: string } {
  const { machine } = options;

  const check = checkCloneDestination({
    destination: options.destination,
    home: machine.info.homeDirectory,
    roots: machine.discoveryRoots.map(({ path }) => path),
    archive: machine.archiveFolder,
  });

  if (check._tag !== "Valid") {
    return {
      problem: destinationHints[check._tag],
      unavailable: check._tag === "OutsideRoots" && machine.discoveryRoots.length === 0,
    };
  }

  const root = machine.discoveryRoots.find(({ path }) => path === check.root);

  if (root?.status === "Unavailable") {
    return {
      unavailable: true,
      problem:
        "This folder is unavailable. Choose another folder or check that the agent can read this one.",
    };
  }

  if (root?.status === "Missing" || root?.status === "NotFolder") {
    return {
      unavailable: true,
      problem: `${check.root} doesn't exist on ${machineLabel(machine)}. Check the repository folders in Fleet.`,
    };
  }

  return checkoutPaths(options.repositories, machine.id).has(check.path)
    ? { problem: "Another repository is already there. Choose a different folder." }
    : { path: check.path };
}
