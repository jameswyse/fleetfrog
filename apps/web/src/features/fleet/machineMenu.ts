import { Copy, FolderCog, Pencil, RefreshCw, ScrollText, Settings, Trash2 } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import {
  openInNewTab,
  type MenuAction,
  type MenuLink,
  type MenuSections,
} from "#/ui/ContextMenu.ts";
import { Icon } from "#/ui/Icon.ts";

import { moveToGroup } from "../groups/moveToGroup.ts";
import { MachineRequest } from "./machineRequests.ts";

import type { Html } from "effect/ui/html";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";
import type { MachineGroup } from "@fleetfrog/protocol/domain/machineGroup";

const plainHostname = /^[a-z0-9][a-z0-9._-]*$/i;

type Send<M> = (request: MachineRequest) => M;

export const canRescan = ({ connection }: Machine) => connection._tag === "Online";

export function machineActions<M>(
  h: Html.H<M>,
  machine: Machine,
  send: Send<M>,
): ReadonlyArray<MenuAction<M> | MenuLink<M>> {
  const { hostname } = machine.info;

  return [
    ...(plainHostname.test(hostname)
      ? [
          {
            kind: "action" as const,
            label: "Copy SSH command",
            icon: Icon(h, Copy),
            onPick: send(MachineRequest.CopiedSshCommand({ command: "ssh " + hostname })),
          },
        ]
      : []),
    {
      kind: "link",
      label: "View in the audit log",
      icon: Icon(h, ScrollText),
      href: AppRoute.AuditLog.href({ search: { machines: [machine.id] } }),
    },
    {
      kind: "link",
      label: "Machine settings",
      icon: Icon(h, Settings),
      href: AppRoute.Machine.href({
        params: { machineId: machine.id },
        search: { tab: "settings" },
      }),
    },
  ];
}

export const removeMachine = <M>(h: Html.H<M>, machine: Machine, send: Send<M>): MenuAction<M> => ({
  kind: "action",
  label: "Remove machine…",
  opensDialog: true,
  icon: Icon(h, Trash2),
  destructive: true,
  onPick: send(MachineRequest.RequestedRemoval({ machine })),
});

export function machineMenu<M>(
  h: Html.H<M>,
  machine: Machine,
  options: {
    readonly href: string;
    readonly groups: ReadonlyArray<MachineGroup>;
    readonly send: Send<M>;
    readonly onMove: (groupId: string | null) => M;
  },
): MenuSections<M> {
  const { href, groups, send, onMove } = options;

  return [
    [openInNewTab(h, href)],
    [
      ...(machine.features.repositories
        ? [
            {
              kind: "action" as const,
              label: "Rescan",
              icon: Icon(h, RefreshCw),
              disabled: !canRescan(machine),
              onPick: send(MachineRequest.RequestedRescan({ machineId: machine.id })),
            },
          ]
        : []),
      ...machineActions(h, machine, send),
      ...moveToGroup(h, { groups, groupId: machine.groupId, onMove }),
    ],
    [removeMachine(h, machine, send)],
  ];
}

export const machineGroupMenu = <M>(
  h: Html.H<M>,
  options: { readonly onEdit: M; readonly onManage: M },
): MenuSections<M> => [
  [
    {
      kind: "action",
      label: "Edit group",
      opensDialog: true,
      icon: Icon(h, Pencil),
      onPick: options.onEdit,
    },
    {
      kind: "action",
      label: "Manage groups",
      opensDialog: true,
      icon: Icon(h, FolderCog),
      onPick: options.onManage,
    },
  ],
];
