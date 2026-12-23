import { Effect, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Upload } from "lucide";

import { DirectoryIcon } from "@fleetfrog/protocol/dashboard/projectDirectory";
import { imageMediaTypes } from "@fleetfrog/protocol/domain/uploadedImage";

import { Icon } from "./Icon.ts";
import { PickedIcon } from "./PickedIcon.ts";
import { drawImage } from "./resizeImage.ts";
import { SymbolGrid } from "./SymbolGrid.ts";

export const IconEvents = UiSchema.TaggedEnum({
  ChangedIcon: { icon: DirectoryIcon },
  StartedReading: {},
  RefusedImage: { message: Schema.String },
});

const Message = UiSchema.TaggedEnum({
  ChangedIcon: { icon: DirectoryIcon },
  FailedImage: {},
  PickedFile: { files: Schema.Array(Schema.instanceOf(File)) },
  ChoseSymbol: { name: Schema.String },
});

const suggestions = {
  group: [
    "folder",
    "monitor",
    "laptop",
    "server",
    "cloud",
    "house",
    "building",
    "briefcase",
    "network",
    "database",
    "hard-drive",
    "cpu",
    "code",
    "flask-conical",
    "container",
    "gamepad-2",
    "tv",
  ],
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

export const readIcon = Command.make(
  "web/ReadIcon",
  { args: { file: Schema.instanceOf(File) }, mode: "switch" },
  ({ file }) =>
    isAccepted(file)
      ? drawImage(file, drawIcon).pipe(
          Effect.match({
            onSuccess: (icon) =>
              Schema.is(DirectoryIcon)(icon)
                ? Message.ChangedIcon({ icon })
                : Message.FailedImage(),
            onFailure: () => Message.FailedImage(),
          }),
        )
      : Effect.succeed(Message.FailedImage()),
);

export const IconPicker = Html.component({
  name: "IconPicker",
  props: Schema.Struct({
    icon: DirectoryIcon,
    fallback: Schema.Literals(["group", "project"]),
    uploads: Schema.Boolean,
    disabled: Schema.Boolean,
  }),
  model: Schema.Null,
  message: Message,
  events: IconEvents,
}).make({
  init: () => null,
  update: {
    ChoseSymbol: ($, { name }) => $.emit(IconEvents.ChangedIcon({ icon: name })),
    ChangedIcon: ($, { icon }) => $.emit(IconEvents.ChangedIcon({ icon })),
    PickedFile: ($, { files: [file] }) =>
      file ? $.emit(IconEvents.StartedReading()).run(readIcon.make({ file })) : $.model,
    FailedImage: ($) =>
      $.emit(
        IconEvents.RefusedImage({
          message: "Choose a PNG, JPEG or WebP image under 5 MB that this browser can open.",
        }),
      ),
  },
  view: (h) => {
    const { icon, fallback, uploads, disabled } = h.props;

    return h.fieldset.class("min-w-0 space-y-3").children(
      h.legend.class("font-medium").children("Icon"),
      h.div.class("flex flex-wrap items-center gap-2").children(
        h.span
          .class("grid size-11 place-items-center rounded-xl bg-accent-soft text-accent-text")
          .children(PickedIcon(h, { key: "icon", icon, fallback, className: "size-6" })),
        uploads &&
          h.label
            .class(
              "relative inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-md border border-line bg-surface px-3 font-medium focus-within:ring-2 focus-within:ring-accent",
            )
            .children(
              Icon(h, Upload),
              "Upload image",
              h.input
                .class("absolute inset-0 w-full cursor-pointer opacity-0")
                .attrs({
                  type: "file",
                  accept: "image/png,image/jpeg,image/webp",
                  "aria-label": "Upload image",
                  "aria-describedby": "image-help",
                })
                .disabled(disabled)
                .value("")
                .on("change", ({ files }) => Message.PickedFile({ files })),
            ),
        icon !== null &&
          h.button
            .attr("type", "button")
            .class(
              "min-h-9 rounded-md px-2.5 font-medium text-accent-text hover:bg-accent-soft disabled:opacity-60",
            )
            .disabled(disabled)
            .on("click", Message.ChangedIcon({ icon: null }))
            .children("Reset icon"),
      ),
      uploads &&
        h.p
          .attr("id", "image-help")
          .class("text-xs text-ink-muted")
          .children("PNG, JPEG or WebP up to 5 MB."),
      SymbolGrid(h, {
        props: {
          selected: icon ?? (fallback === "group" ? "folder" : null),
          suggestions: suggestions[fallback],
          disabled,
        },
        onEmit: Message.ChoseSymbol,
      }),
    );
  },
});
