import { Schema } from "effect";
import { Archive, ArchiveRestore, Download, FolderInput, Link, Pin, PinOff, Trash2 } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import {
  ContextMenu,
  openInNewTab,
  type ContextMenuChange,
  type MenuAction,
  type MenuArea,
  type MenuSections,
  type OpenContextMenu,
} from "#/ui/ContextMenu.ts";
import { Icon } from "#/ui/Icon.ts";
import { LibraryListing } from "@fleetfrog/protocol/library/libraryItem";

import { openedFrom } from "../projects/openedFrom.ts";
import { downloadAddress } from "./itemDetails.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { ProjectId } from "@fleetfrog/protocol/domain/history";

export const ItemRequest = Schema.Struct({
  action: Schema.Literals(["CopyLink", "Pin", "Unpin", "Move", "Archive", "Restore", "Trash"]),
  item: LibraryListing,
});
export type ItemRequest = typeof ItemRequest.Type;

function itemSections<M>(
  h: Html.H<M>,
  item: LibraryListing,
  options: {
    readonly href: string;
    readonly available: boolean;
    readonly movable: boolean;
    readonly send: (request: ItemRequest) => M;
  },
): MenuSections<M> {
  const { href, available, movable, send } = options;

  const entry = (
    action: ItemRequest["action"],
    details: Pick<MenuAction<M>, "label" | "icon" | "opensDialog" | "disabled" | "destructive">,
  ): MenuAction<M> => ({ ...details, kind: "action", onPick: send({ action, item }) });

  return [
    [openInNewTab(h, href), entry("CopyLink", { label: "Copy link", icon: Icon(h, Link) })],
    [
      ...(available && !item.filesMissing
        ? [
            {
              kind: "link" as const,
              label: "Download",
              icon: Icon(h, Download),
              href: downloadAddress(item.item, item.version, item.lead.path),
              download: true,
            },
          ]
        : []),
      ...(item.archived === undefined
        ? [
            item.pinned
              ? entry("Unpin", { label: "Unpin", icon: Icon(h, PinOff) })
              : entry("Pin", { label: "Pin", icon: Icon(h, Pin) }),
            entry("Move", {
              label: "Move",
              icon: Icon(h, FolderInput),
              opensDialog: true,
              disabled: !movable,
            }),
            entry("Archive", { label: "Archive item", icon: Icon(h, Archive), opensDialog: true }),
          ]
        : [entry("Restore", { label: "Restore", icon: Icon(h, ArchiveRestore) })]),
    ],
    [
      entry("Trash", {
        label: "Move item to the trash",
        icon: Icon(h, Trash2),
        destructive: true,
        opensDialog: item.results.length > 0,
      }),
    ],
  ];
}

export function ItemMenu<M, R>(
  h: Html.H<M>,
  options: {
    readonly key: string;
    readonly items: ReadonlyArray<LibraryListing>;
    readonly project: typeof ProjectId.Type | null;
    readonly available: boolean;
    readonly movable: boolean;
    readonly open: OpenContextMenu | null;
    readonly onChange: (change: ContextMenuChange) => M;
    readonly send: (request: ItemRequest) => M;
    readonly view: (area: MenuArea<M>) => View.Content<M, R>;
  },
) {
  const { key, items, project, available, movable, open, onChange, send, view } = options;
  const item = items.find((listed) => listed.item === open?.target);

  return ContextMenu(h, {
    key,
    label: "Actions for " + (item?.title ?? "item"),
    open,
    sections:
      item === undefined
        ? []
        : itemSections(h, item, {
            href: AppRoute.LibraryItem.href({
              params: { item: item.item },
              search: openedFrom(project),
            }),
            available,
            movable,
            send,
          }),
    onChange,
    view,
  });
}
