import { Predicate, Schema } from "effect";
import { Component, UiSchema } from "effect/ui";

import { AppRoute } from "#/app/routes.ts";
import { LibraryFolderRename } from "@fleetfrog/protocol/library/libraryItem";

import { renamedFolders } from "../library/folders/renamedFolders.ts";
import { noText } from "../sessions/sessionList.ts";
import { SearchText } from "../sessions/sessionQueries.ts";
import { projectTab } from "./openedFrom.ts";

import type { ProjectId } from "@fleetfrog/protocol/domain/history";

import type { LibrarySearch } from "../library/libraryView.ts";

const ProjectRoute = AppRoute.subset(["Project"]);
type ProjectRoute = typeof ProjectRoute.Type;
type SessionsSearch = Extract<AppRoute, { _tag: "Sessions" }>["search"];
type ListTab = "library" | "sessions";

const Listed = Schema.Struct({ route: ProjectRoute, text: SearchText });
type Listed = typeof Listed.Type;

const Message = UiSchema.TaggedEnum({
  Renamed: LibraryFolderRename.fields,
  Searched: { text: SearchText },
  Moved: {},
  Forgot: {},
});

export const { Searched } = Message;

export function projectLibrary({ search }: ProjectRoute) {
  const { type, folders, machines, period, from, to, archived } = search;

  return AppRoute.Library({
    search: {
      ...(type && { type }),
      ...(folders && { folders }),
      ...(machines && { machines }),
      ...(period && { period }),
      ...(from && { from }),
      ...(to && { to }),
      ...(archived && { archived }),
    },
  });
}

export function projectSessions({ search }: ProjectRoute) {
  const { machines, agents, period, from, to, edited, folder } = search;

  return AppRoute.Sessions({
    search: {
      ...(machines && { machines: machines.filter(Predicate.isNotNull) }),
      ...(agents && { agents }),
      ...(period && { period }),
      ...(from && { from }),
      ...(to && { to }),
      ...(edited && { edited }),
      ...(folder && { folder }),
      ...(search.repository && { repository: search.repository }),
    },
  });
}

export function libraryTab(
  projectId: typeof ProjectId.Type,
  { projects: _projects, ...search }: LibrarySearch,
) {
  return AppRoute.Project({ params: { projectId }, search: { tab: "library", ...search } });
}

export function sessionsTab(
  projectId: typeof ProjectId.Type,
  { projects: _projects, group: _group, ...search }: SessionsSearch,
) {
  return AppRoute.Project({ params: { projectId }, search: { tab: "sessions", ...search } });
}

const isListed = (
  open: Listed | null,
  project: typeof ProjectId.Type | undefined,
  tab: ListTab,
): open is Listed => open?.route.params.projectId === project && open?.route.search.tab === tab;

export const listedIn = (
  project: typeof ProjectId.Type,
  tab: ListTab,
  open: Listed | null,
): Listed =>
  isListed(open, project, tab) ? open : { route: projectTab(project, tab), text: noText };

function listedAt(route: AppRoute, open: Listed | null): Listed | null {
  if (
    route._tag === "LibraryItem" ||
    route._tag === "LibraryVersion" ||
    route._tag === "LibraryCompare"
  ) {
    return isListed(open, route.search.project, "library") ? open : null;
  }

  if (route._tag === "Session") {
    return isListed(open, route.search.project, "sessions") ||
      isListed(open, route.search.project, "library")
      ? open
      : null;
  }

  if (route._tag !== "Project") {
    return null;
  }

  const { tab } = route.search;

  return tab === "library" || tab === "sessions"
    ? { ...listedIn(route.params.projectId, tab, open), route }
    : null;
}

export const OpenProjectList = Component.define({
  name: "OpenProjectList",
  props: Schema.Struct({ owner: Schema.NullOr(Schema.String), route: AppRoute }),
  model: Schema.NullOr(Listed),
  message: Message,
  shares: { value: ({ model }) => model, receives: ["Searched", "Renamed"] },
}).make({
  init: ({ props }) => listedAt(props.route, null),
  onPropsChange: ({ owner, route }, previous) => {
    if (owner !== previous.owner) {
      return Message.Forgot();
    }

    return route === previous.route ? undefined : Message.Moved();
  },
  update: {
    Searched: ($, { text }) => $.set($.model && { ...$.model, text }),
    Renamed: ($, { project, folder, name }) => {
      const open = $.model;

      if (!open || open.route.params.projectId !== project || !open.route.search.folders) {
        return open;
      }

      const { route } = open;
      const folders = renamedFolders(route.search.folders, folder, name);

      return $.set({ ...open, route: { ...route, search: { ...route.search, folders } } });
    },
    Moved: ($) => $.set(listedAt($.props.route, $.model)),
    Forgot: ($) => $.set(listedAt($.props.route, null)),
  },
});
