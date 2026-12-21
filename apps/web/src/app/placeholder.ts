import { Schema } from "effect";
import { Html } from "effect/ui/html";

import { AppRoute, titles } from "./routes.ts";

export function placeholder(tag: AppRoute["_tag"]) {
  return Html.component({
    name: tag + "Page",
    props: Schema.Struct({ route: AppRoute }),
    model: Schema.Null,
    message: Schema.Never,
  }).make({
    init: () => null,
    update: () => null,
    view: (h) =>
      h.section
        .class("space-y-2 px-4 py-6 sm:px-8")
        .children(
          h.h1.class("text-base font-semibold").children(titles[tag]),
          h.p
            .class("text-sm text-ink-muted")
            .children("This page is still being converted to Effect UI."),
        ),
  });
}
