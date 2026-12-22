import { PickedIcon } from "#/ui/PickedIcon.ts";

import type { Html } from "effect/ui/html";

import type { Group } from "./groupCommands.ts";

export function groupIcon<M>(h: Html.H<M>, { icon }: Pick<Group, "icon">, className: string) {
  return h.span.class("group-mark").children(PickedIcon(h, { icon, fallback: "group", className }));
}
