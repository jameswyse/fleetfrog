import { PickedIcon } from "./PickedIcon.ts";

import type { Html } from "effect/ui/html";

import type { ProjectDirectory } from "@fleetfrog/protocol/dashboard/projectDirectory";

export function projectIcon(
  snapshot: { readonly directory: ProjectDirectory } | null,
  id: string | null,
) {
  return snapshot?.directory.appearances.find(({ projectId }) => projectId === id)?.icon ?? null;
}

export function ProjectLabel<M>(
  h: Html.H<M>,
  key: string,
  {
    name,
    icon,
    group,
  }: {
    readonly name: string;
    readonly icon: string | null;
    readonly group?: { readonly color: string | null } | null;
  },
) {
  return h.span
    .attr("data-color", group?.color ?? "none")
    .class(group === undefined ? "" : "flex min-w-0 items-center gap-2")
    .children(
      h.span
        .attr("aria-hidden", "true")
        .class(group === undefined ? "me-2 inline-block align-text-bottom" : "group-mark")
        .children(
          PickedIcon(h, { key: "project-" + key, icon, fallback: "project", className: "size-4" }),
        ),
      group === undefined ? name : h.span.class("truncate").children(name),
    );
}
