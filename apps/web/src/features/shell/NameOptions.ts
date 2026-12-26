import { Schema } from "effect";
import { Command, Router } from "effect/ui";
import { Html } from "effect/ui/html";

import { RememberingRoute } from "#/app/rememberedRoute.ts";
import { AppRoute } from "#/app/routes.ts";

export const NameOptions = Html.component({
  name: "NameOptions",
  props: Schema.Struct({ address: RememberingRoute, opened: RememberingRoute }),
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: ($) =>
    $.set(null).run(
      ($.props.address._tag === "Repositories"
        ? Router.replace(AppRoute, $.props.opened)
        : Router.patchSearch(AppRoute, $.props.address, $.props.opened.search)
      ).pipe(Command.asNoop),
    ),
  update: () => null,
  view: (h) => h.text(""),
});
