import { AppRoute } from "#/app/routes.ts";
import { PickedIcon } from "#/ui/PickedIcon.ts";
import { sidebarList } from "#/ui/sidebarList.ts";

import { projectOf } from "../../sessions/sessionsView.ts";
import { groupKey } from "./libraryGroups.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { SessionPlaces } from "../../sessions/sessionsView.ts";
import type { LibraryCounted, LibrarySearch } from "../libraryView.ts";

export function projectPanel<M>(
  h: Html.H<M>,
  options: {
    readonly search: LibrarySearch;
    readonly counted: LibraryCounted;
    readonly places: SessionPlaces;
  },
) {
  const { search, counted, places } = options;
  const { projects = [], folders = [] } = search;
  const only = projects.length === 1 ? projects[0] : undefined;

  const entry = (
    key: string,
    chosen: boolean,
    { indent = false, count }: { readonly indent?: boolean; readonly count: number | null },
    patch: Pick<LibrarySearch, "projects" | "folders">,
  ) => {
    const { projects: _projects, folders: _folders, ...kept } = search;

    return (label: string, icon?: View.Content<M>) =>
      h.li.key(key).children(
        h.a
          .attrs({
            href: AppRoute.Library.href({ search: { ...kept, ...patch } }),
            "aria-current": chosen ? "true" : undefined,
          })
          .class(
            sidebarList.row(chosen) +
              " flex min-h-8 items-center gap-2 text-[0.8125rem] " +
              (indent ? "ps-9" : "font-medium"),
          )
          .children(
            icon,
            h.span.key("name").attr("dir", "auto").class("min-w-0 truncate").children(label),
            count !== null &&
              h.span
                .key("count")
                .class(sidebarList.headingCount + " text-ink-muted")
                .children(count.toLocaleString()),
          ),
      );
  };

  return h.nav
    .key("projects")
    .attr("aria-label", "Library projects")
    .class(
      "hidden max-h-[calc(100dvh-var(--app-header-height)-2rem)] overflow-y-auto overscroll-contain lg:sticky lg:top-[calc(var(--app-header-height)+1rem)] lg:block",
    )
    .children(
      h.ul.class(sidebarList.rows).children(
        entry("all", projects.length === 0, { count: null }, {})("All projects"),
        counted.projects.flatMap(({ value, label, count }) => {
          const isChosen = projects.some((id) => id === value);

          if (count === null && !isChosen) {
            return [];
          }

          const { icon, group } = projectOf(places, value);

          const project = entry(
            groupKey(value),
            isChosen && folders.length === 0,
            { count },
            { projects: [value] },
          )(
            label,
            h.span
              .key("icon")
              .attr("data-color", group?.color ?? "none")
              .children(
                h.span.class("group-mark").children(
                  PickedIcon(h, {
                    key: groupKey(value),
                    icon,
                    fallback: "project",
                    className: "size-4",
                  }),
                ),
              ),
          );

          return value === only
            ? [
                project,
                ...counted.folders.map((folder) =>
                  entry(
                    `folder-${folder.value ?? ""}`,
                    folders.includes(folder.value),
                    { indent: true, count: folder.count },
                    { projects, folders: [folder.value] },
                  )(folder.label),
                ),
              ]
            : [project];
        }),
      ),
    );
}
