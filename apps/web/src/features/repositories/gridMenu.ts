import { machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { moveToGroup } from "../groups/moveToGroup.ts";
import { fleetActions, fleetScope, repositoryActions, sectionActions } from "./gridActions.ts";
import { GridMessage as Message } from "./gridMessages.ts";
import { rowScope } from "./repositoryBatch.ts";
import { groupOf, sectionTitle } from "./repositoryLayout.ts";

import type { Html } from "effect/ui/html";

import type { MenuSections } from "#/ui/ContextMenu.ts";
import type { Machine, Repository } from "@fleetfrog/protocol/domain/fleet";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";
import type { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

import type { GridOptions, Placement } from "./gridLayout.ts";
import type { ArrangedSection } from "./repositoryLayout.ts";

type Message = typeof Message.Type;
type GridView = Html.H<Message>;

interface GridProps extends Pick<typeof GridOptions.Type, "fleet" | "layout" | "live"> {
  readonly admin: boolean;
}

interface GridMenu {
  readonly label: string;
  readonly sections: MenuSections<Message>;
}

export const menuTarget = {
  repository: (key: RepositoryKey) => `repository:${key}`,
  section: (id: string) => `section:${id}`,
  machine: (id: MachineId) => `machine:${id}`,
};

const onPlaceRepository = (edit: typeof Placement.Type) => Message.Placed({ edit });

function repositoryMenu(
  h: GridView,
  { fleet, layout }: GridProps,
  repository: Repository,
): GridMenu {
  const { key } = repository;

  const { fetch, pull, clone, pin, visibility, createGroup } = repositoryActions(
    h,
    { fleet, repository, layout },
    {
      onFetch: Message.RequestedBatch({
        request: { _tag: "Fetch", scope: rowScope(repository) },
      }),
      onPull: Message.OpenedDialog({ dialog: { action: "Pull", repository: key } }),
      onClone: Message.OpenedDialog({ dialog: { action: "Clone", repository: key } }),
      onCreateGroup: Message.RequestedGroup({ repository: key }),
      onPlace: onPlaceRepository,
    },
  );

  return {
    label: `Actions for ${repository.label}`,
    sections: [
      [fetch, pull, clone],
      [
        pin,
        visibility,
        ...moveToGroup(h, {
          groups: layout.groups,
          groupId: groupOf(layout, repository)?.id ?? null,
          onMove: (groupId) => onPlaceRepository({ _tag: "Move", key, groupId }),
        }),
        createGroup,
      ],
    ],
  };
}

function sectionMenu(
  h: GridView,
  { fleet, layout, live }: GridProps,
  { id, section, repositories }: ArrangedSection,
): GridMenu {
  const title = sectionTitle(section);

  const { batch, group } = sectionActions(
    h,
    {
      fleet,
      layout,
      live,
      title,
      group: section._tag === "Group" ? section.group : null,
      repositories,
    },
    {
      onFetch: (request) => Message.RequestedBatch({ request }),
      onBatch: (action, keys) =>
        Message.OpenedDialog({
          dialog: { action: "SectionBatch", batch: action, section: id, title, keys },
        }),
      onPlace: (edit) => Message.ChangedLayout({ edit }),
      onOpenGroup: (dialog) => Message.OpenedDialog({ dialog }),
    },
  );

  return {
    label: `Actions for ${title}`,
    sections: [
      batch ? [batch.fetch, batch.pull, batch.clone] : [],
      group ? [group.edit, group.up, group.down] : [],
      group ? [group.delete] : [],
    ],
  };
}

function machineMenu(h: GridView, { fleet, live, admin }: GridProps, machine: Machine): GridMenu {
  const { fetch, pull, rescan, settings } = fleetActions(
    h,
    { fleet, machine, live, admin },
    {
      onFetch: Message.RequestedBatch({ request: { _tag: "Fetch", scope: fleetScope(machine) } }),
      onPull: Message.OpenedDialog({ dialog: { action: "MachinePull", machineId: machine.id } }),
      onRescan: Message.RequestedRescan({ machineId: machine.id }),
    },
  );

  return {
    label: `Actions for ${machineLabel(machine)}`,
    sections: [[fetch, pull, rescan], settings ? [settings] : []],
  };
}

export function gridMenu(
  h: GridView,
  props: GridProps,
  sections: ReadonlyArray<ArrangedSection>,
  target: string | undefined,
): GridMenu {
  const { repositories, machines } = props.fleet;
  const repository = repositories.find(({ key }) => menuTarget.repository(key) === target);

  if (repository) {
    return repositoryMenu(h, props, repository);
  }

  const section = sections.find(({ id }) => menuTarget.section(id) === target);

  if (section) {
    return sectionMenu(h, props, section);
  }

  const machine = machines.find(({ id }) => menuTarget.machine(id) === target);

  return machine ? machineMenu(h, props, machine) : { label: "Actions", sections: [] };
}
