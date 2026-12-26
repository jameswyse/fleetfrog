import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Archive } from "lucide";

import { Button } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { LibraryArchiving } from "@fleetfrog/protocol/library/libraryItem";

import { ArchiveItemDialog } from "./ArchiveItemDialog.ts";

const Events = UiSchema.TaggedEnum({ Archived: {} });
const Message = UiSchema.TaggedEnum({ Opened: {}, Closed: {}, Archived: {} });

export const ArchiveItem = Html.component({
  name: "ArchiveItem",
  props: Schema.Struct({ owner: Schema.String, item: LibraryArchiving.fields.item }),
  model: Schema.Struct({ open: Schema.Boolean }),
  message: Message,
  events: Events,
}).make({
  init: () => ({ open: false }),
  update: {
    Opened: ($) => $.evolve({ open: true }),
    Closed: ($) => $.evolve({ open: false }),
    Archived: ($) => $.evolve({ open: false }).emit(Events.Archived()),
  },
  view: (h, { open }) =>
    h.div.children(
      Button(h, { tone: "quiet", onPress: Message.Opened() }).children(
        Icon(h, Archive),
        "Archive item",
      ),
      open &&
        ArchiveItemDialog(h, {
          key: "archive",
          props: h.props,
          onEmit: { Closed: () => Message.Closed(), Archived: () => Message.Archived() },
        }),
    ),
});
