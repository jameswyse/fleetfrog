import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";

import { noText } from "../sessions/sessionList.ts";
import { SearchText } from "../sessions/sessionQueries.ts";
import { LibraryItemPage } from "./LibraryItemPage.ts";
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
  OpenedFromProject: { overview: LibraryRoute },
  Searched: { text: SearchText },
});

function projectList(route: LibraryPageRoute) {
  const project = route._tag === "LibraryItem" ? route.search.project : undefined;

  return project === undefined ? undefined : AppRoute.Library({ search: { projects: [project] } });
}

export const LibraryPage = Html.component({
  name: "LibraryPage",
  props: Schema.Struct({ route: LibraryPageRoute, owner: Schema.String }),
  model: Schema.Struct({ overview: LibraryRoute, text: SearchText }),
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
  init: ({ props: { route } }) => ({
    overview: route._tag === "Library" ? route : (projectList(route) ?? AppRoute.Library()),
    text: noText,
  }),
  onPropsChange: ({ route }, previous) => {
    const overview = projectList(route);

    if (overview !== undefined) {
      return Message.OpenedFromProject({ overview });
    }

    return route._tag !== "Library" && previous.route._tag === "Library"
      ? Message.LeftOverview({ overview: previous.route })
      : undefined;
  },
  update: {
    LeftOverview: ($, { overview }) => $.evolve({ overview }),
    OpenedFromProject: ($, { overview }) => $.evolve({ overview, text: noText }),
    Searched: ($, { text }) => $.evolve({ text }),
  },
  view: (h, { overview, text }) => {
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
            : LibraryItemPage(h, { key: "item", props: { owner, route, overview, text } }),
        );
  },
});
