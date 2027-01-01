import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";

import { AppRoute } from "#/app/routes.ts";

import { noText } from "../sessions/sessionList.ts";
import { SearchText } from "../sessions/sessionQueries.ts";
import { shelfOf } from "./libraryView.ts";

export const ListedLibrary = Schema.Struct({
  overview: AppRoute.subset(["Library"]),
  text: SearchText,
  recent: Schema.optionalKey(Schema.Array(Schema.String)),
  laterPages: Schema.Record(Schema.String, Schema.Int),
});
type ListedLibrary = typeof ListedLibrary.Type;

const Message = UiSchema.TaggedEnum({
  Searched: { text: SearchText, directory: Schema.optionalKey(Schema.String) },
  Moved: {},
  RecentOrder: { ids: Schema.Array(Schema.String) },
  LoadedLater: { list: Schema.String, pages: Schema.Int },
});

export const { Searched, RecentOrder, LoadedLater } = Message;

const unsearched: ListedLibrary = {
  overview: AppRoute.Library(),
  text: noText,
  laterPages: {},
};

function keepsSearch(next: ListedLibrary["overview"], previous: ListedLibrary["overview"]) {
  const shelf = shelfOf(previous.search);

  return (
    next.search.directory === previous.search.directory &&
    (shelfOf(next.search) === shelf || (shelf === null && shelfOf(next.search) === "archive"))
  );
}

const listedAt = (route: AppRoute, listed: ListedLibrary): ListedLibrary =>
  route._tag === "Library"
    ? {
        text: keepsSearch(route, listed.overview) ? listed.text : noText,
        overview: route,
        laterPages: listed.laterPages,
      }
    : listed;

export const OpenLibraryList = Component.define({
  name: "OpenLibraryList",
  props: Schema.Struct({ route: AppRoute }),
  model: ListedLibrary,
  message: Message,
  shares: { value: ({ model }) => model, receives: ["Searched", "RecentOrder", "LoadedLater"] },
}).make({
  init: ({ props }) => listedAt(props.route, unsearched),
  onPropsChange: () => Message.Moved(),
  update: {
    RecentOrder: ($, { ids }) =>
      $.props.route._tag === "Library" && Object.keys($.props.route.search).length === 0
        ? $.evolve({ recent: ids })
        : $,
    LoadedLater: ($, { list, pages }) =>
      $.evolve({ laterPages: (lists) => ({ ...lists, [list]: pages }) }),
    Searched: ($, { text, directory }) =>
      $.evolve({
        text,
        ...(directory && { overview: AppRoute.Library({ search: { directory } }) }),
      }),
    Moved: ($) => $.set(listedAt($.props.route, $.model)),
  },
});
