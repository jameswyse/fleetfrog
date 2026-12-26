import { Schema } from "effect";
import { Html } from "effect/ui/html";

import { SidebarPage } from "#/ui/SidebarLayout.ts";

import { Collection } from "./Collection.ts";

export const SessionSettings = Html.component({
  name: "SessionSettings",
  props: Schema.Struct({ owner: Schema.String }),
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: () => null,
  view: (h) =>
    SidebarPage(h, {
      title: "Sessions",
      content: [Collection(h, { key: "collection", props: { owner: h.props.owner } })],
    }),
});
