import { Effect, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { SavedIcon } from "@fleetfrog/protocol/domain/savedIcon";
import { imageMediaTypes } from "@fleetfrog/protocol/domain/uploadedImage";

import { Button } from "./Button.ts";
import { groupSymbols } from "./groupSymbols.ts";
import { IconTabs } from "./IconTabs.ts";
import { namedChoice, pictureAddress } from "./PickedIcon.ts";
import { drawImage } from "./resizeImage.ts";

const IconEvents = UiSchema.TaggedEnum({
  ChangedIcon: { icon: SavedIcon },
  StartedReading: {},
  RefusedImage: { message: Schema.String },
});

const Message = UiSchema.TaggedEnum({
  ChangedIcon: { icon: SavedIcon },
  FailedImage: {},
  PickedFile: { file: Schema.instanceOf(File) },
});

const suggestions = {
  library: [
    "folder",
    "file-text",
    "book",
    "book-open",
    "notebook",
    "scroll-text",
    "clipboard-list",
    "list-checks",
    "calendar",
    "map",
    "route",
    "globe",
    "image",
    "images",
    "camera",
    "film",
    "music",
    "palette",
    "brush",
    "pen-tool",
    "ruler",
    "drafting-compass",
    "box",
    "boxes",
    "package",
    "printer",
    "cpu",
    "circuit-board",
    "wrench",
    "hammer",
    "code",
    "terminal",
    "server",
    "database",
    "chart-line",
    "receipt",
    "wallet",
    "briefcase",
    "graduation-cap",
    "flask-conical",
    "lightbulb",
    "rocket",
    "gamepad",
    "house",
    "leaf",
    "heart",
    "star",
    "flag",
  ],
  group: [...groupSymbols.keys()],
  project: [
    "folder",
    "layers",
    "brain",
    "hospital",
    "rocket",
    "code",
    "terminal",
    "server",
    "database",
    "cloud",
    "smartphone",
    "monitor",
    "globe",
    "network",
    "workflow",
    "cpu",
    "circuit-board",
    "bot",
    "sparkles",
    "heart",
    "leaf",
    "sprout",
    "flower",
    "sun",
    "moon",
    "flame",
    "zap",
    "lightbulb",
    "coffee",
    "book",
    "music",
    "camera",
    "gamepad",
    "house",
    "building",
    "briefcase",
    "palette",
    "shapes",
    "box",
    "package",
    "hammer",
    "wrench",
    "flask-conical",
    "chart-line",
    "shield",
    "star",
    "mountain",
    "compass",
  ],
};

function drawIcon(bitmap: ImageBitmap) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 64;
  const context = canvas.getContext("2d");

  if (!context) {
    return null;
  }

  const ratio = 64 / Math.max(bitmap.width, bitmap.height);
  const width = bitmap.width * ratio;
  const height = bitmap.height * ratio;
  context.drawImage(bitmap, (64 - width) / 2, (64 - height) / 2, width, height);

  return canvas.toDataURL("image/png");
}

function isAccepted(file: File) {
  return imageMediaTypes.some((type) => type === file.type) && file.size <= 5 * 1024 * 1024;
}

const readIcon = Command.make(
  "web/ReadIcon",
  { args: { file: Schema.instanceOf(File) }, mode: "switch" },
  ({ file }) =>
    isAccepted(file)
      ? drawImage(file, drawIcon).pipe(
          Effect.match({
            onSuccess: (icon) =>
              Schema.is(SavedIcon)(icon) ? Message.ChangedIcon({ icon }) : Message.FailedImage(),
            onFailure: () => Message.FailedImage(),
          }),
        )
      : Effect.succeed(Message.FailedImage()),
);

export const IconPicker = Html.component({
  name: "IconPicker",
  props: Schema.Struct({
    icon: Schema.NullOr(Schema.String),
    fallback: Schema.Literals(["group", "project", "library"]),
    disabled: Schema.Boolean,
  }),
  model: Schema.Null,
  message: Message,
  events: IconEvents,
}).make({
  init: () => null,
  update: {
    ChangedIcon: ($, { icon }) => $.emit(IconEvents.ChangedIcon({ icon })),
    PickedFile: ($, { file }) => $.emit(IconEvents.StartedReading()).run(readIcon.make({ file })),
    FailedImage: ($) =>
      $.emit(
        IconEvents.RefusedImage({
          message: "Choose a PNG, JPEG or WebP image under 5 MB that this browser can open.",
        }),
      ),
  },
  view: (h) => {
    const { icon, fallback, disabled } = h.props;

    return h.div.class("flex min-h-0 min-w-0 flex-1 flex-col items-start [&>div]:w-full").children(
      IconTabs(h, {
        props: {
          current: namedChoice(icon),
          image: icon && pictureAddress(icon),
          disabled,
          suggestions: suggestions[fallback],
        },
        onEmit: (event) =>
          event._tag === "ChoseImage"
            ? Message.PickedFile({ file: event.file })
            : Message.ChangedIcon({
                icon:
                  event.icon._tag === "Symbol"
                    ? event.icon.name
                    : event.icon._tag.toLowerCase() + ":" + event.icon.name,
              }),
      }),
      icon !== null &&
        Button(h, {
          disabled,
          className: "mt-3 shrink-0 short:sm:absolute short:sm:end-0 short:sm:top-0 short:sm:mt-0",
          onPress: Message.ChangedIcon({ icon: null }),
        }).children("Reset icon"),
    );
  },
});
