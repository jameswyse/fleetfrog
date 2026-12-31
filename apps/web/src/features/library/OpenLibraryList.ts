import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";

import { AppRoute } from "#/app/routes.ts";

import { noText } from "../sessions/sessionList.ts";
import { SearchText } from "../sessions/sessionQueries.ts";

export const ListedLibrary = Schema.Struct({
  overview: AppRoute.subset(["Library"]),
  text: SearchText,
  recent: Schema.optionalKey(Schema.Array(Schema.String)),
});
type ListedLibrary = typeof ListedLibrary.Type;

const Message = UiSchema.TaggedEnum({
  Searched: { text: SearchText, directory: Schema.optionalKey(Schema.String) },
  Moved: {},
  RecentOrder: { ids: Schema.Array(Schema.String) },
});

export const { Searched, RecentOrder } = Message;

const unsearched: ListedLibrary = { overview: AppRoute.Library(), text: noText };

const listedAt = (route: AppRoute, listed: ListedLibrary): ListedLibrary =>
  route._tag === "Library"
    ? {
        text: route.search.directory === listed.overview.search.directory ? listed.text : noText,
        overview: route,
      }
    : listed;

export const OpenLibraryList = Component.define({
  name: "OpenLibraryList",
  props: Schema.Struct({ route: AppRoute }),
  model: ListedLibrary,
  message: Message,
  shares: { value: ({ model }) => model, receives: ["Searched", "RecentOrder"] },
}).make({
  init: ({ props }) => listedAt(props.route, unsearched),
  onPropsChange: () => Message.Moved(),
  update: {
    RecentOrder: ($, { ids }) =>
      $.props.route._tag === "Library" && Object.keys($.props.route.search).length === 0
        ? $.evolve({ recent: ids })
        : $,
    Searched: ($, { text, directory }) =>
      $.evolve({
        text,
        ...(directory && { overview: AppRoute.Library({ search: { directory } }) }),
      }),
    Moved: ($) => $.set(listedAt($.props.route, $.model)),
  },
});
