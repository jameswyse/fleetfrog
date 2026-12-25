import { Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";

import { listedIn, OpenProjectList, projectLibrary } from "../projects/OpenProjectList.ts";
import { noText } from "../sessions/sessionList.ts";
import { SearchText } from "../sessions/sessionQueries.ts";
import { LibraryComparePage } from "./compare/LibraryComparePage.ts";
import { LibraryItemPage } from "./LibraryItemPage.ts";
import { LibraryOverview, LibraryRoute } from "./LibraryOverview.ts";
import { LibraryPatch } from "./libraryView.ts";

export const LibraryPageRoute = AppRoute.subset([
  "Library",
  "LibraryItem",
  "LibraryVersion",
  "LibraryCompare",
]);
export type LibraryPageRoute = typeof LibraryPageRoute.Type;

const Message = UiSchema.TaggedEnum({
  LeftOverview: { overview: LibraryRoute },
  Searched: { text: SearchText },
  Narrowed: { search: LibraryPatch },
});

export const LibraryPage = Html.component({
  name: "LibraryPage",
  props: Schema.Struct({ route: LibraryPageRoute, owner: Schema.String }),
  model: Schema.Struct({
    overview: LibraryRoute,
    text: SearchText,
  }),
  message: Message,
  reads: { open: OpenProjectList },
  children: ({ model, props: { route, owner } }) => ({
    overview: Component.child(LibraryOverview, {
      props: {
        owner,
        overview: route._tag === "Library" ? route : model.overview,
        shown: route._tag === "Library",
        text: model.text,
        project: null,
      },
      onEmit: (event) => event,
    }),
  }),
}).make({
  init: ({ props: { route } }) => ({
    overview: route._tag === "Library" ? route : AppRoute.Library(),
    text: noText,
  }),
  onPropsChange: ({ route }, previous) =>
    route._tag !== "Library" && previous.route._tag === "Library"
      ? Message.LeftOverview({ overview: previous.route })
      : undefined,
  update: {
    LeftOverview: ($, { overview }) => $.evolve({ overview }),
    Searched: ($, { text }) => $.evolve({ text }),
    Narrowed: ($, { search }) =>
      $.props.route._tag === "Library"
        ? $.run(Router.patchSearch(AppRoute, $.props.route, search).pipe(Command.asNoop))
        : $.model,
  },
  view: (h, { overview, text }) => {
    const { route, owner } = h.props;

    const page = h.div.class("flex flex-1 flex-col");

    if (route._tag === "Library") {
      return page.children(
        h.h1.attrs({ tabindex: "-1", autofocus: "" }).class("sr-only").children("Library"),
        h.children.overview(),
      );
    }

    if (route._tag === "LibraryCompare") {
      return page.children(
        LibraryComparePage(h, { key: `compare:${route.params.item}`, props: { owner, route } }),
      );
    }

    const { project } = route.search;
    const opened = project === undefined ? null : listedIn(project, "library", h.reads.open);

    const listed =
      opened === null
        ? { overview, text }
        : { overview: projectLibrary(opened.route), text: opened.text };

    return page.children(
      LibraryItemPage(h, {
        key: "item",
        props: { owner, route, ...listed },
      }),
    );
  },
});
