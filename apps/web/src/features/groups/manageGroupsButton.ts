import { Html } from "effect/ui/html";
import { FolderCog, FolderPlus } from "lucide";

import { Icon } from "#/ui/Icon.ts";

import { toolClass } from "../overview/overviewMenus.ts";

export const manageGroupsRef = Html.ref("Manage groups", "button");

export function manageGroupsButton<M>(
  h: Html.H<M>,
  { hasGroups, onPress }: { readonly hasGroups: boolean; readonly onPress: M },
) {
  const label = hasGroups ? "Manage groups" : "New group";

  return h.button
    .key("manage-groups")
    .ref(manageGroupsRef)
    .attrs({ type: "button", "aria-label": label, title: label })
    .on("click", onPress)
    .class(toolClass(false) + (hasGroups ? " md:px-2.5" : ""))
    .children(
      Icon(h, hasGroups ? FolderCog : FolderPlus),
      !hasGroups && h.span.class("max-md:hidden").children(label),
    );
}
