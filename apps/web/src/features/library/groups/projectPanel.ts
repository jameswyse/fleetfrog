import { PickedIcon } from "#/ui/PickedIcon.ts";
import { sidebarList } from "#/ui/sidebarList.ts";

import { projectOf } from "../../sessions/sessionsView.ts";
import { dropPlace, type ItemPlace } from "../libraryDrag.ts";
import { groupKey, unlistedProjects } from "./libraryGroups.ts";
import { libraryHref, type ProjectArea } from "./projectMenu.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { GroupDrag } from "../../groups/groupDrag.ts";
import type { SessionPlaces } from "../../sessions/sessionsView.ts";
import type { LibraryCounted, LibrarySearch } from "../libraryView.ts";

export function projectPanel<M>(
  h: Html.H<M>,
  options: {
    readonly search: LibrarySearch;
    readonly counted: LibraryCounted;
    readonly places: SessionPlaces;
    readonly area: ProjectArea<M>;
    readonly drag: GroupDrag | null;
  },
) {
  const { search, counted, places, area, drag } = options;
  const { projects = [], folders = [] } = search;
  const only = projects.length === 1 ? projects[0] : undefined;

  const listed = counted.projects.filter(
    ({ value, count }) => count !== null || projects.some((id) => id === value),
  );

  const unlisted =
    drag === null
      ? []
      : unlistedProjects(
          listed.map(({ value }) => value),
          places,
        ).map((value) => ({ value, label: projectOf(places, value).name, count: null }));

  const entry = (
    key: string,
    chosen: boolean,
    {
      indent = false,
      count,
      place,
    }: {
      readonly indent?: boolean;
      readonly count: number | null;
      readonly place?: Omit<ItemPlace, "shownIn">;
    },
    patch: Pick<LibrarySearch, "projects" | "folders">,
  ) => {
    return (label: string, icon?: View.Content<M>, menu?: ReturnType<ProjectArea<M>>) => {
      const link = h.a
        .attrs({
          href: libraryHref(search, patch),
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
        );

      return h.li
        .key(key)
        .attrs(place === undefined ? {} : dropPlace({ shownIn: "panel", ...place }, drag))
        .class(
          "rounded-md data-drop:bg-surface data-drop:outline-2 data-drop:-outline-offset-2 data-drop:outline-accent",
        )
        .children(menu?.children(link) ?? link);
    };
  };

  return h.nav
    .key("projects")
    .attr("aria-label", "Library projects")
    .class(
      "hidden max-h-[calc(100dvh-var(--app-header-height)-2rem)] overflow-y-auto overscroll-contain lg:sticky lg:top-[calc(var(--app-header-height)+1rem)] lg:block",
      drag && "z-20",
    )
    .children(
      h.ul.class(sidebarList.rows).children(
        entry("all", projects.length === 0, { count: null }, {})("All projects"),
        [...listed, ...unlisted].flatMap(({ value, label, count }) => {
          const isChosen = projects.some((id) => id === value);
          const { icon, group } = projectOf(places, value);

          const project = entry(
            groupKey(value),
            isChosen && folders.length === 0,
            { count, place: { project: value } },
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
            area(value),
          );

          return value === only
            ? [
                project,
                ...counted.folders.map((folder) =>
                  entry(
                    `folder-${folder.value ?? ""}`,
                    folders.includes(folder.value),
                    {
                      indent: true,
                      count: folder.count,
                      place: { project: value, folder: folder.value },
                    },
                    { projects, folders: [folder.value] },
                  )(folder.label),
                ),
              ]
            : [project];
        }),
      ),
    );
}
