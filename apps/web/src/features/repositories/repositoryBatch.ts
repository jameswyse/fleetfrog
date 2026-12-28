import { Schema } from "effect";

import { maximumGroupNameLength } from "@fleetfrog/protocol/domain/activity";
import { cloneSource } from "@fleetfrog/protocol/domain/cloneDestination";

import { cloneBlocker } from "../actions/actionAvailability.ts";
import { PullDialog } from "../actions/PullDialog.ts";
import { GroupCloneDialog } from "./GroupCloneDialog.ts";
import { rowKeys, originalFleet } from "./renamedRepositories.ts";

import type { Html } from "effect/ui/html";

import type { Repository } from "@fleetfrog/protocol/domain/fleet";
import type { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

import type { RepositoryFleet } from "./repositoryFleet.ts";

export const BatchDialog = Schema.Literals(["Pull", "Clone"]);

export function repositoriesScope(title: string, keys: ReadonlyArray<RepositoryKey>) {
  const [first, ...others] = keys;

  return first === undefined
    ? null
    : {
        _tag: "Repositories" as const,
        groupName: title.slice(0, maximumGroupNameLength),
        repositoryKeys: [first, ...others] as const,
      };
}

export function rowScope(repository: Repository) {
  const keys = rowKeys(repository);
  const scope = keys.length > 1 && repositoriesScope(repository.label, keys);

  return scope || { _tag: "Repository" as const, repositoryKey: repository.key };
}

export function canCloneAny(fleet: RepositoryFleet, repositories: ReadonlyArray<Repository>) {
  return fleet.machines.some(
    (machine) =>
      cloneBlocker(machine) === null &&
      repositories.some(
        (repository) =>
          cloneSource(repository) !== undefined &&
          !repository.checkouts.some(({ machineId }) => machineId === machine.id),
      ),
  );
}

export function batchDialog<M>(
  h: Html.H<M>,
  options: {
    readonly dialog: typeof BatchDialog.Type;
    readonly fleet: RepositoryFleet;
    readonly title: string;
    readonly keys: ReadonlyArray<RepositoryKey>;
    readonly close: () => M;
  },
) {
  const { dialog, fleet, title, keys, close } = options;
  const scope = repositoriesScope(title, keys);
  const onEmit = { Closed: close, Started: close };

  if (scope === null) {
    return null;
  }

  return dialog === "Pull"
    ? PullDialog(h, { key: "pull", props: { fleet: originalFleet(fleet), scope }, onEmit })
    : GroupCloneDialog(h, {
        key: "clone",
        props: {
          fleet,
          groupName: scope.groupName,
          repositories: fleet.repositories.filter(({ key }) => keys.includes(key)),
        },
        onEmit,
      });
}
