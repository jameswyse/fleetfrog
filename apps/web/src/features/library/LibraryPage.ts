import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { ProjectId } from "@fleetfrog/protocol/domain/history";
import { LibrarySort } from "@fleetfrog/protocol/library/libraryItem";

import { noText } from "../sessions/sessionList.ts";
import { SearchText } from "../sessions/sessionQueries.ts";
import { LibraryItemPage } from "./LibraryItemPage.ts";
import { newestFirst } from "./libraryListing.ts";
import { LibraryOverview, LibraryRoute } from "./LibraryOverview.ts";
import { LibraryTrashPage } from "./trash/LibraryTrashPage.ts";

export const LibraryPageRoute = AppRoute.subset([
  "Library",
  "LibraryTrash",
  "LibraryItem",
  "LibraryVersion",
]);
export type LibraryPageRoute = typeof LibraryPageRoute.Type;

const Message = UiSchema.TaggedEnum({
  LeftOverview: { overview: LibraryRoute },
  OpenedFromProject: { project: ProjectId },
  Searched: { text: SearchText },
});

const openedFrom = (route: LibraryPageRoute) =>
  route._tag === "LibraryItem" ? route.search.project : undefined;

const projectList = (project: typeof ProjectId.Type) => ({
  overview: AppRoute.Library({ search: { projects: [project] } }),
  text: noText,
  sort: newestFirst,
});

export const LibraryPage = Html.component({
  name: "LibraryPage",
  props: Schema.Struct({ route: LibraryPageRoute, owner: Schema.String }),
  model: Schema.Struct({
    overview: LibraryRoute,
    text: SearchText,
    sort: Schema.NullOr(LibrarySort),
  }),
  message: Message,
  children: ({ model, props: { route, owner } }) => ({
    overview: Component.child(LibraryOverview, {
      props: {
        owner,
        overview: route._tag === "Library" ? route : model.overview,
        shown: route._tag === "Library",
        text: model.text,
      },
      onEmit: { Searched: ({ text }) => Message.Searched({ text }) },
    }),
  }),
}).make({
  init: ({ props: { route } }) => {
    const project = openedFrom(route);

    return project === undefined
      ? {
          overview: route._tag === "Library" ? route : AppRoute.Library(),
          text: noText,
          sort: null,
        }
      : projectList(project);
  },
  onPropsChange: ({ route }, previous) => {
    const project = openedFrom(route);

    if (project !== undefined) {
      return Message.OpenedFromProject({ project });
    }

    return route._tag !== "Library" && previous.route._tag === "Library"
      ? Message.LeftOverview({ overview: previous.route })
      : undefined;
  },
  update: {
    LeftOverview: ($, { overview }) => $.evolve({ overview, sort: null }),
    OpenedFromProject: ($, { project }) => $.evolve(projectList(project)),
    Searched: ($, { text }) => $.evolve({ text }),
  },
  view: (h, { overview, text, sort }) => {
    const { route, owner } = h.props;

    const page = h.div.class("flex flex-1 flex-col");

    return route._tag === "Library"
      ? page.children(
          h.h1.attrs({ tabindex: "-1", autofocus: "" }).class("sr-only").children("Library"),
          h.children.overview(),
        )
      : page.children(
          route._tag === "LibraryTrash"
            ? LibraryTrashPage(h, { key: "trash", props: { owner, overview } })
            : LibraryItemPage(h, { key: "item", props: { owner, route, overview, text, sort } }),
        );
  },
});
