import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { LibraryKind } from "@fleetfrog/protocol/library/libraryFiles";

import { kinds } from "../libraryTypes.ts";
import { previewNotice } from "./previewNotice.ts";

const Message = UiSchema.TaggedEnum({ Failed: {} });

export const MediaPreview = Html.component({
  name: "MediaPreview",
  props: Schema.Struct({
    source: Schema.String,
    format: Schema.Literals(["image", "video"]),
    label: Schema.String,
    fileName: Schema.String,
    kind: LibraryKind,
  }),
  model: Schema.Struct({ failed: Schema.Boolean }),
  message: Message,
}).make({
  init: () => ({ failed: false }),
  update: { Failed: ($) => $.evolve({ failed: true }) },
  view: (h, { failed }) => {
    const { source, format, label, fileName, kind } = h.props;

    if (failed) {
      return previewNotice(
        h,
        kinds[kind].icon,
        fileName,
        "This file couldn’t be shown. Download it to open it.",
      );
    }

    return format === "image"
      ? h.div
          .class("grid size-full place-items-center p-3")
          .children(
            h.img
              .attrs({ src: source, alt: label, decoding: "async" })
              .on("error", Message.Failed())
              .class("size-full object-contain"),
          )
      : h.video
          .attrs({
            src: source,
            controls: "",
            playsinline: "",
            preload: "metadata",
            "aria-label": label,
          })
          .on("error", Message.Failed())
          .class("size-full bg-canvas object-contain");
  },
});
