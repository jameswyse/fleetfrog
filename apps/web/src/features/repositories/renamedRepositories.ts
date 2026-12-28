import { pullRequestGroups } from "@fleetfrog/protocol/domain/github";
import { repositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

import { cellFor, checkoutKey } from "./cellSummary.ts";

import type { Repository } from "@fleetfrog/protocol/domain/fleet";
import type { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import type { RepositoryLayout } from "@fleetfrog/protocol/domain/repositoryLayout";

import type { RepositoryFleet } from "./repositoryFleet.ts";
import type { RepositorySelection } from "./RepositorySelection.ts";

export function renamedRepositories(fleet: RepositoryFleet, layout: RepositoryLayout) {
  const hidden = new Set(layout.hidden);

  const confirmed = fleet.repositories.filter(
    ({ github, checkouts }) =>
      github?.repositoryId && !checkouts.some(({ checkout }) => checkout.githubTransferred),
  );

  const combined = new Map<RepositoryKey, Repository>();
  const folded = new Set<RepositoryKey>();

  for (const { repos } of pullRequestGroups(confirmed).values()) {
    const current = repos.find((repo) => !repo.github?.renamedTo);

    if (!current || current.identity._tag !== "Remote") {
      continue;
    }

    const owner = current.identity.path.split("/")[0]?.toLowerCase();

    const old = repos.filter(
      (other) =>
        other.github?.renamedTo &&
        other.github.repositoryId === current.github?.repositoryId &&
        other.identity._tag === "Remote" &&
        other.identity.path.split("/")[0]?.toLowerCase() === owner &&
        hidden.has(current.key) === hidden.has(other.key),
    );

    if (old.length) {
      for (const other of old) {
        folded.add(other.key);
      }

      combined.set(current.key, {
        ...current,
        checkouts: [...current.checkouts, ...old.flatMap((repo) => repo.checkouts)],
      });
    }
  }

  return combined.size
    ? {
        ...fleet,
        originals: fleet.repositories,
        repositories: fleet.repositories
          .filter(({ key }) => !folded.has(key))
          .map((repo) => combined.get(repo.key) ?? repo),
      }
    : fleet;
}

export function rowKeys(repository: Repository) {
  const keys = new Set<RepositoryKey>();

  if (repository.github?.repositoryId) {
    for (const { checkout } of repository.checkouts) {
      keys.add(repositoryKey(checkout.identity));
    }
  }

  keys.delete(repository.key);

  return [repository.key, ...keys] as const;
}

export function renamedKeys(repositories: readonly Repository[]) {
  return repositories.flatMap((repository) => {
    const keys = rowKeys(repository);

    return keys.length > 1 ? [keys] : [];
  });
}

export function gridAliases(repositories: readonly Repository[]) {
  const aliases = renamedKeys(repositories);

  return aliases.length ? { aliases } : {};
}

export function formerNames(repository: Repository, format: "name" | "path" = "name") {
  if (!repository.github?.repositoryId) {
    return [];
  }

  const names = new Set<string>();

  for (const {
    checkout: { identity },
  } of repository.checkouts) {
    if (identity._tag === "Remote" && repositoryKey(identity) !== repository.key) {
      names.add(
        format === "path" ? identity.path : identity.path.slice(identity.path.indexOf("/") + 1),
      );
    }
  }

  return [...names];
}

export function rowFor(fleet: RepositoryFleet, key: RepositoryKey) {
  return fleet.repositories.find(
    (repo) => repo.key === key || (fleet.originals && rowKeys(repo).includes(key)),
  );
}

export function originalFleet(fleet: RepositoryFleet) {
  return fleet.originals ? { ...fleet, repositories: fleet.originals } : fleet;
}

export function rowLayout(
  layout: RepositoryLayout,
  repositories: readonly Repository[],
): RepositoryLayout {
  const names = renamedKeys(repositories);

  if (!names.length) {
    return layout;
  }

  const pinned = new Set(layout.pinned);

  const membership = new Map(
    layout.groups.flatMap(({ id, repositories: keys }) => keys.map((key) => [key, id] as const)),
  );

  for (const keys of names) {
    const [current] = keys;

    const group = keys.map((key) => membership.get(key)).find((id) => id !== undefined);

    if (keys.some((key) => pinned.has(key))) {
      pinned.add(current);
    }

    for (const key of keys) {
      membership.delete(key);

      if (key !== current) {
        pinned.delete(key);
      }
    }

    if (group) {
      membership.set(current, group);
    }
  }

  return {
    ...layout,
    pinned: [...pinned],
    groups: layout.groups.map((group) => ({
      ...group,
      repositories: [...membership].flatMap(([key, id]) => (id === group.id ? [key] : [])),
    })),
  };
}

export function originalRepositories(fleet: RepositoryFleet, row: Repository) {
  if (!fleet.originals) {
    return [row];
  }

  const keys = rowKeys(row);

  return fleet.originals
    .filter(({ key }) => keys.includes(key))
    .toSorted((a, b) => keys.indexOf(a.key) - keys.indexOf(b.key));
}

export function cloneRepository(fleet: RepositoryFleet, key: RepositoryKey) {
  const row = rowFor(fleet, key);
  const source = originalFleet(fleet).repositories.find((repo) => repo.key === key);

  return source && row ? { ...source, checkouts: row.checkouts } : null;
}

export function gridSelection(fleet: RepositoryFleet, selection: RepositorySelection) {
  if (!fleet.originals || selection.machine === null) {
    return selection;
  }

  const row = fleet.repositories.find(({ key }) => key === selection.repository);
  const cell = row && cellFor(row, selection.machine);

  if (!row || !cell) {
    return selection;
  }

  const selected =
    cell.entries.find(({ checkout }) => checkout.path === selection.path) ?? cell.primary;

  return { ...selection, repository: checkoutKey(row, selected) };
}
