import { PickedIcon } from "#/ui/PickedIcon.ts";
import { sharedElement } from "#/ui/sharedElement.ts";

import { detailNote } from "../overview/OverviewTable.ts";

import type { Html } from "effect/ui/html";

import type { OverviewProject } from "./projectsView.ts";

export function projectIdentity<M>(h: Html.H<M>, item: OverviewProject, compact: boolean) {
  const { project, name, repositoryNames } = item;
  const { projectId } = project;

  return h.span
    .class("flex min-w-0 items-center max-xs:flex-wrap " + (compact ? "gap-3" : "gap-3.5"))
    .children(
      h.span
        .class(
          "group-mark shared-element grid shrink-0 place-items-center " +
            (compact ? "" : "size-9 rounded-lg bg-fill"),
        )
        .attr("data-color", item.color ?? "none")
        .onMount(sharedElement({ name: "project-icon-" + projectId }))
        .children(
          PickedIcon(h, {
            key: projectId,
            icon: item.icon,
            fallback: "project",
            className: "size-5",
          }),
        ),
      h.span.class("min-w-0").children(
        h.span
          .onMount(sharedElement({ name: "project-name-" + projectId }))
          .class(
            "shared-element block w-fit max-w-full truncate leading-snug font-semibold text-ink group-hover:text-accent-text " +
              (compact ? "text-[0.9375rem]" : "text-base"),
          )
          .children(name),
        repositoryNames.length > 0 &&
          h.span
            .attr("id", "project-note-" + projectId)
            .class(detailNote(compact))
            .children(repositoryNames.join(", ")),
      ),
    );
}
