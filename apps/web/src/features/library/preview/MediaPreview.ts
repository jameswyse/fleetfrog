import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { paneLoadingMark } from "#/ui/Loading.ts";
import { LibraryKind } from "@fleetfrog/protocol/library/libraryFiles";

import { kinds } from "../libraryTypes.ts";
import { pictureFit } from "../pictureFit.ts";
import { previewNotice } from "./previewNotice.ts";
import { previewAdvice, PreviewPlace } from "./previewPlace.ts";

const firstFrame = "#t=0.001";

const Message = UiSchema.TaggedEnum({ Loaded: {}, Failed: {} });
const Events = UiSchema.TaggedEnum({ Failed: {} });

export const MediaPreview = Html.component({
  name: "MediaPreview",
  props: Schema.Struct({
    source: Schema.String,
    format: Schema.Literals(["audio", "image", "video"]),
    mediaType: Schema.String,
    label: Schema.String,
    fileName: Schema.String,
    kind: LibraryKind,
    place: PreviewPlace,
  }),
  model: Schema.Struct({ state: Schema.Literals(["Loading", "Loaded", "Failed"]) }),
  message: Message,
  events: Events,
}).make({
  init: () => ({ state: "Loading" }),
  update: {
    Loaded: ($) => $.evolve({ state: "Loaded" }),
    Failed: ($) => $.evolve({ state: "Failed" }).emit(Events.Failed()),
  },
  view: (h, { state }) => {
    const { source, format, mediaType, label, fileName, kind, place } = h.props;

    if (state === "Failed") {
      return previewNotice(
        h,
        kinds[kind].icon,
        fileName,
        `This file couldn’t be ${format === "audio" ? "played" : "shown"}. ${previewAdvice[place].open}`,
      );
    }

    if (format === "audio") {
      return h.div
        .class("grid size-full place-items-center p-4")
        .children(
          h.audio
            .attrs({ src: source, controls: "", preload: "metadata", "aria-label": label })
            .on("error", Message.Failed())
            .class("w-full max-w-xl"),
        );
    }

    return format === "image"
      ? h.div.class("relative size-full p-3").children(
          state === "Loading" && paneLoadingMark(h, "Hub", "absolute inset-0"),
          h.img
            .attrs({ src: source, alt: label, decoding: "async" })
            .on("load", Message.Loaded())
            .on("error", Message.Failed())
            .class(pictureFit({ mediaType }) + (state === "Loading" ? " invisible" : "")),
        )
      : h.video
          .attrs({
            src: source + firstFrame,
            controls: "",
            playsinline: "",
            preload: "metadata",
            "aria-label": label,
          })
          .on("error", Message.Failed())
          .class("size-full bg-canvas object-contain");
  },
});
