import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";

import { AppRoute } from "#/app/routes.ts";

import { noText } from "../sessions/sessionList.ts";
import { SearchText } from "../sessions/sessionQueries.ts";

export const ListedLibrary = Schema.Struct({
  overview: AppRoute.subset(["Library"]),
  text: SearchText,
});
type ListedLibrary = typeof ListedLibrary.Type;

const Message = UiSchema.TaggedEnum({
  Searched: { text: SearchText, directory: Schema.optionalKey(Schema.String) },
  Moved: {},
});

export const { Searched } = Message;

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
  shares: { value: ({ model }) => model, receives: ["Searched"] },
}).make({
  init: ({ props }) => listedAt(props.route, unsearched),
  onPropsChange: () => Message.Moved(),
  update: {
    Searched: ($, { text, directory }) =>
      $.evolve({
        text,
        ...(directory && { overview: AppRoute.Library({ search: { directory } }) }),
      }),
    Moved: ($) => $.set(listedAt($.props.route, $.model)),
  },
});
