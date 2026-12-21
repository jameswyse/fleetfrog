import { Schema } from "effect";

import { detailsPage } from "./detailsPage.ts";
import { icon } from "./directoryIcons.ts";
import { Page, type Snapshot } from "./directoryModel.ts";

import type { Html } from "effect/ui/html";

const Target = Schema.Struct({ kind: Schema.Literals(["project", "group"]), id: Schema.String });
export type Target = typeof Target.Type;
export const Menu = Schema.Struct({ ...Target.fields, x: Schema.Number, y: Schema.Number });

export function menuButton<M>(
  h: Html.H<M>,
  target: Target,
  { blocked, opened }: { blocked: boolean; opened: (menu: typeof Menu.Type) => M },
) {
  const button = h.button.disabled(blocked);

  if (blocked) {
    return button;
  }

  return button
    .on("contextmenu", ({ x, y }) => opened({ ...target, x, y }), {
      preventDefault: true,
    })
    .on(
      "keydown",
      ({ key, shift }) =>
        key === "ContextMenu" || (key === "F10" && shift)
          ? opened({ ...target, x: 0, y: 0 })
          : undefined,
      { preventDefault: true },
    );
}

export function projectMenu<M>(
  h: Html.H<M>,
  menu: typeof Menu.Type | null,
  snapshot: Snapshot,
  options: { groups: boolean; opened: (event: { page: Page; projectId?: string }) => M; closed: M },
) {
  if (!menu) {
    return null;
  }

  const project =
    menu.kind === "project" ? snapshot.projects.find((p) => p.projectId === menu.id) : undefined;

  const group =
    menu.kind === "group" ? snapshot.directory.groups.find((g) => g.id === menu.id) : undefined;

  if (!project && !group) {
    return null;
  }

  const row = "flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-left hover:bg-ink/5";

  return h.dialog
    .modal(true)
    .attr("aria-label", "Actions for " + (group?.name ?? project?.name ?? ""))
    .attr("closedby", "any")
    .class(
      "fixed inset-auto left-[calc(50vw-7rem)] top-[25dvh] data-[x]:left-[clamp(8px,attr(data-x_px),100vw-15rem)] data-[y]:top-[clamp(8px,attr(data-y_px),100dvh-15rem)] m-0 w-56 max-w-[95vw] overflow-auto overscroll-contain rounded-xl border border-line bg-surface p-1.5 text-sm text-ink shadow-xl backdrop:bg-transparent",
    )
    .attrs({
      "data-x": menu.x ? String(menu.x) : undefined,
      "data-y": menu.y ? String(menu.y) : undefined,
    })
    .on("cancel", options.closed)
    .children(
      h.p
        .class("truncate px-2 py-1.5 text-xs font-medium text-ink-muted")
        .children(project?.name ?? group?.name),
      project && [
        h.button
          .class(row)
          .on("click", options.opened({ page: Page.Browse(), projectId: project.projectId }))
          .children(icon(h, "project"), "Open project"),
        h.button
          .class(row)
          .on(
            "click",
            options.opened({ page: detailsPage(snapshot, project), projectId: project.projectId }),
          )
          .children(icon(h, "edit"), "Edit project"),
        h.button
          .class(row + " text-danger")
          .on(
            "click",
            options.opened({
              page: Page.Delete({ revision: project.revision }),
              projectId: project.projectId,
            }),
          )
          .children(icon(h, "trash"), "Delete project"),
      ],
      group &&
        (options.groups
          ? [
              h.button
                .class(row)
                .on(
                  "click",
                  options.opened({ page: Page.Group({ original: group, confirm: false }) }),
                )
                .children(icon(h, "edit"), "Edit group"),
              h.button
                .class(row + " text-danger")
                .on(
                  "click",
                  options.opened({ page: Page.Group({ original: group, confirm: true }) }),
                )
                .children(icon(h, "trash"), "Delete group"),
            ]
          : [
              h.button
                .class(row)
                .on("click", options.opened({ page: Page.Create({ groupId: group.id }) }))
                .children(icon(h, "plus"), "Create project here"),
              h.a
                .class(row)
                .attr("href", "/settings/groups")
                .children(icon(h, "groups"), "Manage groups"),
            ]),
      h.button
        .class(row + " border-t border-line text-ink-muted")
        .on("click", options.closed)
        .children(icon(h, "close"), "Cancel"),
    );
}
