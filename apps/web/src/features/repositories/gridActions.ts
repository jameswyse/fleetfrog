import {
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  CloudDownload,
  Eye,
  EyeOff,
  FolderDown,
  FolderPlus,
  FolderSearch,
  Pencil,
  Pin,
  PinOff,
  Settings,
  Trash2,
} from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";

import { canFetch, canPull, cloneBlocker, machineBlocker } from "../actions/actionAvailability.ts";
import { rowKeys, originalFleet } from "./renamedRepositories.ts";
import { canCloneAny, repositoriesScope, rowScope } from "./repositoryBatch.ts";

import type { Html } from "effect/ui/html";

import type { MenuAction, MenuLink } from "#/ui/ContextMenu.ts";
import type { BatchRequest } from "@fleetfrog/protocol/domain/activity";
import type { Machine, Repository } from "@fleetfrog/protocol/domain/fleet";
import type { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import type {
  RepositoryGroup,
  RepositoryGroupId,
  RepositoryLayout,
} from "@fleetfrog/protocol/domain/repositoryLayout";

import type { GridEdit, Placement } from "./gridLayout.ts";
import type { GroupAction } from "./gridMessages.ts";
import type { BatchDialog } from "./repositoryBatch.ts";
import type { RepositoryFleet } from "./repositoryFleet.ts";

interface RepositoryHandlers<M> {
  readonly onFetch: M;
  readonly onPull: M;
  readonly onClone: M;
  readonly onCreateGroup: M;
  readonly onPlace: (edit: typeof Placement.Type) => M;
}

export function visibilityAction<M>(
  h: Html.H<M>,
  key: RepositoryKey,
  layout: RepositoryLayout | null,
  onChange: (edit: typeof GridEdit.cases.Hide.Type) => M,
): MenuAction<M> {
  const hidden = layout?.hidden?.includes(key) ?? false;

  return {
    kind: "action",
    label: hidden ? "Unhide" : "Hide",
    icon: Icon(h, hidden ? Eye : EyeOff),
    disabled: layout === null,
    onPick: onChange({ _tag: "Hide", key, hidden: !hidden }),
  };
}

export function repositoryActions<M>(
  h: Html.H<M>,
  options: {
    readonly fleet: RepositoryFleet;
    readonly repository: Repository;
    readonly layout: RepositoryLayout | null;
  },
  on: RepositoryHandlers<M>,
) {
  const { fleet, repository, layout } = options;
  const { key } = repository;
  const pinned = layout?.pinned.includes(key) ?? false;
  const holders = new Set(repository.checkouts.map(({ machineId }) => machineId));

  const canClone = fleet.machines.some(
    (machine) => !holders.has(machine.id) && cloneBlocker(machine) === null,
  );

  return {
    fetch: {
      kind: "action",
      label: "Fetch on every machine",
      icon: Icon(h, CloudDownload),
      disabled: !canFetch(fleet, [repository]),
      onPick: on.onFetch,
    },
    pull: {
      kind: "action",
      label: "Pull on every machine",
      icon: Icon(h, ArrowDownToLine),
      opensDialog: true,
      disabled: !canPull(originalFleet(fleet), rowScope(repository)),
      onPick: on.onPull,
    },
    clone: {
      kind: "action",
      label: "Clone to another machine",
      icon: Icon(h, FolderDown),
      opensDialog: true,
      disabled: !canClone,
      onPick: on.onClone,
    },
    pin: {
      kind: "action",
      label: pinned ? "Unpin" : "Pin to top",
      icon: Icon(h, pinned ? PinOff : Pin),
      disabled: layout === null,
      onPick: on.onPlace({ _tag: "Pin", key, pinned: !pinned }),
    },
    visibility: visibilityAction(h, key, layout, on.onPlace),
    createGroup: {
      kind: "action",
      label: "New group…",
      icon: Icon(h, FolderPlus),
      opensDialog: true,
      onPick: on.onCreateGroup,
    },
  } satisfies Record<string, MenuAction<M>>;
}

interface SectionTarget {
  readonly fleet: RepositoryFleet;
  readonly layout: RepositoryLayout;
  readonly live: boolean;
  readonly title: string;
  readonly group: RepositoryGroup | null;
  readonly repositories: ReadonlyArray<Repository>;
}

interface SectionHandlers<M> {
  readonly onFetch: (request: BatchRequest) => M;
  readonly onBatch: (batch: typeof BatchDialog.Type, keys: ReadonlyArray<RepositoryKey>) => M;
  readonly onPlace: (edit: typeof GridEdit.cases.Place.Type) => M;
  readonly onOpenGroup: (dialog: typeof GroupAction.Type) => M;
}

export function sectionActions<M>(h: Html.H<M>, options: SectionTarget, on: SectionHandlers<M>) {
  const { fleet, layout, live, title, group, repositories } = options;
  const count = plural(repositories.length, "repository", "repositories");
  const keys = repositories.map(({ key }) => key);
  const scope = repositoriesScope(title, repositories.flatMap(rowKeys));

  const place = (groupId: RepositoryGroupId, side: "Before" | "After") => {
    const index = layout.groups.findIndex(({ id }) => id === groupId);

    const target =
      index === -1 ? undefined : layout.groups[side === "Before" ? index - 1 : index + 1];

    return {
      disabled: target === undefined,
      onPick: on.onPlace({ _tag: "Place", groupId, side, targetId: target?.id ?? groupId }),
    };
  };

  return {
    batch:
      scope === null
        ? null
        : ({
            fetch: {
              kind: "action",
              label: `Fetch ${count}`,
              icon: Icon(h, CloudDownload),
              disabled: !live || !canFetch(fleet, repositories),
              onPick: on.onFetch({ _tag: "Fetch", scope }),
            },
            pull: {
              kind: "action",
              label: `Pull ${count}…`,
              icon: Icon(h, ArrowDownToLine),
              opensDialog: true,
              disabled: !live || !canPull(originalFleet(fleet), scope),
              onPick: on.onBatch("Pull", scope.repositoryKeys),
            },
            clone: {
              kind: "action",
              label: "Clone to a machine…",
              icon: Icon(h, FolderDown),
              opensDialog: true,
              disabled: !live || !canCloneAny(fleet, repositories),
              onPick: on.onBatch("Clone", keys),
            },
          } satisfies Record<string, MenuAction<M>>),
    group:
      group === null
        ? null
        : ({
            edit: {
              kind: "action",
              label: "Edit group…",
              icon: Icon(h, Pencil),
              opensDialog: true,
              onPick: on.onOpenGroup({ action: "Edit", group }),
            },
            up: {
              kind: "action",
              label: "Move up",
              icon: Icon(h, ArrowUp),
              ...place(group.id, "Before"),
            },
            down: {
              kind: "action",
              label: "Move down",
              icon: Icon(h, ArrowDown),
              ...place(group.id, "After"),
            },
            delete: {
              kind: "action",
              label: "Delete group…",
              icon: Icon(h, Trash2),
              opensDialog: true,
              destructive: true,
              onPick: on.onOpenGroup({ action: "Delete", group }),
            },
          } satisfies Record<string, MenuAction<M>>),
  };
}

export function fleetScope(machine: Machine | null) {
  return machine === null
    ? ({ _tag: "All" } as const)
    : ({ _tag: "Machine", machineId: machine.id } as const);
}

interface FleetTarget {
  readonly fleet: RepositoryFleet;
  readonly machine: Machine | null;
  readonly live: boolean;
  readonly admin: boolean;
}

interface FleetHandlers<M> {
  readonly onFetch: M;
  readonly onPull: M;
  readonly onRescan: M;
}

export function fleetActions<M>(h: Html.H<M>, options: FleetTarget, on: FleetHandlers<M>) {
  const { fleet, machine, live, admin } = options;
  const blocked = machine !== null && machineBlocker(machine, "Fetch") !== null;

  return {
    fetch: {
      kind: "action",
      label: "Fetch every repository",
      icon: Icon(h, CloudDownload),
      disabled:
        machine === null
          ? !live || !fleet.machines.some((item) => machineBlocker(item, "Fetch") === null)
          : blocked,
      onPick: on.onFetch,
    } satisfies MenuAction<M>,
    pull: {
      kind: "action",
      label: "Pull every checkout",
      icon: Icon(h, ArrowDownToLine),
      opensDialog: true,
      disabled:
        !canPull(originalFleet(fleet), fleetScope(machine)) || (machine === null ? !live : blocked),
      onPick: on.onPull,
    } satisfies MenuAction<M>,
    rescan: {
      kind: "action",
      label: machine === null ? "Rescan every machine" : "Rescan now",
      icon: Icon(h, FolderSearch),
      disabled: machine === null ? !live : machine.connection._tag === "Offline",
      onPick: on.onRescan,
    } satisfies MenuAction<M>,
    settings:
      machine !== null && admin
        ? ({
            kind: "link",
            label: "Machine settings",
            icon: Icon(h, Settings),
            href: AppRoute.Machine.href({
              params: { machineId: machine.id },
              search: { tab: "settings" },
            }),
          } satisfies MenuLink<M>)
        : null,
  };
}
