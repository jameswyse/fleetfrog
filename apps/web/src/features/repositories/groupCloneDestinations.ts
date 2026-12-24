import {
  checkFolderPath,
  cloneSource,
  expandHome,
  suggestCloneDestination,
} from "@fleetfrog/protocol/domain/cloneDestination";

import { checkoutPaths } from "../actions/actionAvailability.ts";
import { draftFromSuggestion, draftPath, draftProblem } from "../actions/cloneDestinationDraft.ts";

import type { Machine, Repository } from "@fleetfrog/protocol/domain/fleet";
import type { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

import type { DestinationDraft } from "../actions/cloneDestinationDraft.ts";
import type { RepositoryFleet } from "./repositoryFleet.ts";

type CloneRow =
  | {
      readonly _tag: "Clonable";
      readonly repository: Repository;
      readonly suggested: DestinationDraft;
      readonly draft: DestinationDraft;
    }
  | { readonly _tag: "Unclonable"; readonly repository: Repository };

export function missingOn(repositories: ReadonlyArray<Repository>, machine: Machine) {
  return repositories.filter(
    ({ checkouts }) => !checkouts.some(({ machineId }) => machineId === machine.id),
  );
}

function candidatesFor(
  fleet: RepositoryFleet,
  repositories: ReadonlyArray<Repository>,
  machine: Machine,
) {
  const occupied = new Set(checkoutPaths(fleet.repositories, machine.id));

  return missingOn(repositories, machine).map((repository): CloneRow => {
    if (cloneSource(repository) === undefined) {
      return { _tag: "Unclonable", repository };
    }

    const suggestion = suggestCloneDestination({
      repository,
      target: machine,
      machines: fleet.machines,
      occupied,
    });

    const draft = draftFromSuggestion({ machine, suggestion, repositoryName: repository.name });

    occupied.add(expandHome(draftPath(draft), machine.info.homeDirectory));

    return { _tag: "Clonable", repository, suggested: draft, draft };
  });
}

export function rowsFor(options: {
  readonly fleet: RepositoryFleet;
  readonly repositories: ReadonlyArray<Repository>;
  readonly machine: Machine;
  readonly edits: Readonly<Record<string, DestinationDraft>>;
}): ReadonlyArray<CloneRow> {
  return candidatesFor(options.fleet, options.repositories, options.machine).map((row) =>
    row._tag === "Clonable"
      ? { ...row, draft: options.edits[row.repository.key] ?? row.suggested }
      : row,
  );
}

export function clonableDestinations(rows: ReadonlyArray<CloneRow>) {
  return rows.flatMap((row) =>
    row._tag === "Clonable" ? [{ key: row.repository.key, draft: row.draft }] : [],
  );
}

export function selectedDestinations(
  rows: ReadonlyArray<CloneRow>,
  chosen: ReadonlyArray<RepositoryKey>,
) {
  const selected = new Set(chosen);

  return clonableDestinations(rows).filter(({ key }) => selected.has(key));
}

export function problemsFor(options: {
  readonly fleet: RepositoryFleet;
  readonly machine: Machine;
  readonly chosen: ReadonlyArray<{
    readonly key: RepositoryKey;
    readonly draft: DestinationDraft;
  }>;
}) {
  const claimed = new Set<string>();

  return new Map(
    options.chosen.flatMap(({ key, draft }) => {
      const folder = checkFolderPath({
        path: draftPath(draft),
        home: options.machine.info.homeDirectory,
      });

      const path = folder._tag === "Valid" ? folder.path : null;

      const problem =
        draftProblem({
          draft,
          machine: options.machine,
          repositories: options.fleet.repositories,
        }) ??
        (path !== null && claimed.has(path)
          ? "Another repository you chose uses this folder."
          : null);

      if (path !== null) {
        claimed.add(path);
      }

      return problem === null ? [] : [[key, problem] as const];
    }),
  );
}
