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

const Message = UiSchema.TaggedEnum({ Searched: { text: SearchText }, Moved: {}, Forgot: {} });

export const { Searched } = Message;

const unsearched: ListedLibrary = { overview: AppRoute.Library(), text: noText };

const listedAt = (route: AppRoute, listed: ListedLibrary): ListedLibrary =>
  route._tag === "Library" ? { ...listed, overview: route } : listed;

export const OpenLibraryList = Component.define({
  name: "OpenLibraryList",
  props: Schema.Struct({ owner: Schema.NullOr(Schema.String), route: AppRoute }),
  model: ListedLibrary,
  message: Message,
  shares: { value: ({ model }) => model, receives: ["Searched"] },
}).make({
  init: ({ props }) => listedAt(props.route, unsearched),
  onPropsChange: ({ owner, route }, previous) => {
    if (owner !== previous.owner) {
      return Message.Forgot();
    }

    return route === previous.route ? undefined : Message.Moved();
  },
  update: {
    Searched: ($, { text }) => $.evolve({ text }),
    Moved: ($) => $.set(listedAt($.props.route, $.model)),
    Forgot: ($) => $.set(listedAt($.props.route, unsearched)),
  },
});
