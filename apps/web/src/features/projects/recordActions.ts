import { icon } from "./directoryIcons.ts";

import type { Html } from "effect/ui/html";

import type { MenuAction } from "#/ui/ContextMenu.ts";

export function recordActions<M>(
  h: Html.H<M>,
  {
    edit,
    remove,
    disabled,
  }: {
    readonly edit: M;
    readonly remove: M;
    readonly disabled: boolean;
  },
): ReadonlyArray<MenuAction<M>> {
  return [
    {
      kind: "action",
      label: "Edit",
      icon: icon(h, "edit"),
      onPick: edit,
      opensDialog: true,
      disabled,
    },
    {
      kind: "action",
      label: "Delete…",
      icon: icon(h, "trash"),
      onPick: remove,
      opensDialog: true,
      disabled,
      destructive: true,
    },
  ];
}
