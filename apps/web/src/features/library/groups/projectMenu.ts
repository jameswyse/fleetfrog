import { AppRoute } from "#/app/routes.ts";
import {
  ContextMenu,
  openInNewTab,
  type ContextMenuChange,
  type MenuArea,
  type OpenContextMenu,
} from "#/ui/ContextMenu.ts";

import { icon as directoryIcon } from "../../projects/directoryIcons.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { SessionPlaces } from "../../sessions/sessionsView.ts";
import type { LibrarySearch } from "../libraryView.ts";

export type ProjectArea<M> = (project: string | null) => ReturnType<MenuArea<M>> | null;

const places = { heading: "heading:", panel: "panel:" };

export const libraryHref = (
  { projects: _projects, folders: _folders, ...kept }: LibrarySearch,
  patch: Pick<LibrarySearch, "projects" | "folders">,
) => AppRoute.Library.href({ search: { ...kept, ...patch } });

export function ProjectMenu<M, R>(
  h: Html.H<M>,
  options: {
    readonly search: LibrarySearch;
    readonly projects: SessionPlaces["projects"];
    readonly open: OpenContextMenu | null;
    readonly onChange: (change: ContextMenuChange) => M;
    readonly view: (areas: Record<keyof typeof places, ProjectArea<M>>) => View.Content<M, R>;
  },
) {
  const { search, projects, open, onChange, view } = options;
  const id = open?.target.slice(open.target.indexOf(":") + 1);
  const project = id === undefined ? undefined : projects.get(id);

  return ContextMenu(h, {
    key: "library-projects",
    label: "Actions for " + (project?.name ?? "project"),
    open,
    sections:
      id === undefined || project === undefined
        ? []
        : [
            [openInNewTab(h, libraryHref(search, { projects: [id] }))],
            [
              {
                kind: "link",
                label: "Open project",
                icon: directoryIcon(h, "project"),
                href: AppRoute.Project.href({ params: { projectId: id } }),
              },
            ],
          ],
    onChange,
    view: (area) => {
      const areaIn =
        (place: string): ProjectArea<M> =>
        (listed) =>
          listed !== null && projects.has(listed) ? area(place + listed) : null;

      return view({ heading: areaIn(places.heading), panel: areaIn(places.panel) });
    },
  });
}
