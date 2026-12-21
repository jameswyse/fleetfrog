import { Schema } from "effect";
import { Html } from "effect/ui/html";
import { Server } from "lucide";

import { Icon } from "../Icon.ts";
import { namedIcon } from "../iconLibrary.ts";

export const SymbolIcon = Html.component({
  name: "SymbolIcon",
  props: Schema.Struct({ name: Schema.String, className: Schema.String }),
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: () => null,
  view: (h) => Icon(h, namedIcon(h.props.name) ?? Server, h.props.className),
});
