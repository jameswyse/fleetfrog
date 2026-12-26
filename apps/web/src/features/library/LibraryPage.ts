import { Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";

import { listedIn, OpenProjectList, projectLibrary } from "../projects/OpenProjectList.ts";
import { SearchText } from "../sessions/sessionQueries.ts";
import { LibraryComparePage } from "./compare/LibraryComparePage.ts";
import { LibraryPatch } from "./libraryFilters.ts";
import { LibraryItemPage } from "./LibraryItemPage.ts";
import { LibraryOverview } from "./LibraryOverview.ts";
import { ListedLibrary, OpenLibraryList, Searched } from "./OpenLibraryList.ts";

export const LibraryPageRoute = AppRoute.subset([
  "Library",
  "LibraryItem",
  "LibraryVersion",
  "LibraryCompare",
]);
export type LibraryPageRoute = typeof LibraryPageRoute.Type;

const Message = UiSchema.TaggedEnum({
  Searched: { text: SearchText },
  Narrowed: { search: LibraryPatch },
});

const Props = Schema.Struct({ route: LibraryPageRoute, owner: Schema.String });

const OpenPage = Html.component({
  name: "OpenLibraryPage",
  props: Schema.Struct({ ...Props.fields, listed: ListedLibrary }),
  model: Schema.Null,
  message: Message,
  reads: { open: OpenProjectList },
  children: ({ props: { route, owner, listed } }) => ({
    overview: Component.child(LibraryOverview, {
      props: {
        owner,
        overview: route._tag === "Library" ? route : listed.overview,
        shown: route._tag === "Library",
        text: listed.text,
        project: null,
      },
      onEmit: (event) => event,
    }),
  }),
}).make({
  init: () => null,
  update: {
    Searched: ($, { text }) => $.send(OpenLibraryList, Searched({ text })),
    Narrowed: ($, { search }) =>
      $.props.route._tag === "Library"
        ? $.run(Router.patchSearch(AppRoute, $.props.route, search).pipe(Command.asNoop))
        : $.model,
  },
  view: (h) => {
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
        ? h.props.listed
        : { overview: projectLibrary(opened.route), text: opened.text };

    return page.children(
      LibraryItemPage(h, {
        key: "item",
        props: { owner, route, ...listed },
      }),
    );
  },
});

export const LibraryPage = Html.component({
  name: "LibraryPage",
  props: Props,
  model: Schema.Null,
  message: Schema.Never,
  reads: { listed: OpenLibraryList },
}).make({
  init: () => null,
  update: () => null,
  view: (h) => OpenPage(h, { props: { ...h.props, listed: h.reads.listed } }),
});
