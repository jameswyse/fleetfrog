import { Effect, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Icon } from "#/ui/Icon.ts";
import { iconNames, namedIcon } from "#/ui/iconLibrary.ts";
import { DirectoryIcon } from "@fleetfrog/protocol/dashboard/projectDirectory";

import { icon as glyph } from "./directoryIcons.ts";
import { action, input, Edit, EditorFeedback } from "./directoryModel.ts";

export const IconEvents = UiSchema.TaggedEnum({
  ChangedIcon: { icon: DirectoryIcon },
  ChangedFeedback: { edit: EditorFeedback },
});

const Message = UiSchema.TaggedEnum({
  ChangedIcon: { icon: DirectoryIcon },
  FailedImage: {},
  PickedFile: { files: Schema.Array(Schema.instanceOf(File)) },
  ConfirmedSearch: {},
  SearchedIcons: { text: Schema.String },
});

const popular = [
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
];

export function badge<M>(h: Html.H<M>, name: string | null, fallback: "project" | "folder") {
  if (name?.startsWith("data:")) {
    return h.img.class("size-5 shrink-0 rounded-sm object-contain").attrs({ src: name, alt: "" });
  }

  const node = name ? namedIcon(name) : undefined;

  return node ? Icon(h, node, "size-5") : glyph(h, fallback);
}

export const readIcon = Command.make(
  "Directory/readIcon",
  { args: { file: Schema.instanceOf(File) }, mode: "switch" },
  ({ file }) =>
    Effect.tryPromise(async () => {
      if (
        !["image/png", "image/jpeg", "image/webp"].includes(file.type) ||
        file.size > 5 * 1024 * 1024
      ) {
        return null;
      }

      const bitmap = await createImageBitmap(file);

      try {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 64;
        const context = canvas.getContext("2d");

        if (!context) {
          return null;
        }

        const ratio = 64 / Math.max(bitmap.width, bitmap.height);
        const w = bitmap.width * ratio;
        const height = bitmap.height * ratio;
        context.drawImage(bitmap, (64 - w) / 2, (64 - height) / 2, w, height);

        return canvas.toDataURL("image/png");
      } finally {
        bitmap.close();
      }
    }).pipe(
      Effect.match({
        onSuccess: (value) =>
          value && Schema.is(DirectoryIcon)(value)
            ? Message.ChangedIcon({ icon: value })
            : Message.FailedImage(),
        onFailure: () => Message.FailedImage(),
      }),
    ),
);

export const IconPicker = Html.component({
  name: "IconPicker",
  props: Schema.Struct({
    icon: DirectoryIcon,
    fallback: Schema.Literals(["folder", "project"]),
    disabled: Schema.Boolean,
  }),
  model: Schema.String,
  message: Message,
  events: IconEvents,
  restore: false,
}).make({
  init: () => "",
  update: {
    ConfirmedSearch: ($) => $.model,
    SearchedIcons: (_, { text }) => text,
    ChangedIcon: ($, { icon }) => $.emit(IconEvents.ChangedIcon({ icon })),
    PickedFile: ($, { files: [file] }) =>
      file
        ? $.emit(IconEvents.ChangedFeedback({ edit: Edit.Uploading() })).run(
            readIcon.make({ file }),
          )
        : $.model,
    FailedImage: ($) =>
      $.emit(
        IconEvents.ChangedFeedback({
          edit: Edit.Problem({
            text: "Choose a PNG, JPEG or WebP image under 5 MB that this browser can open.",
          }),
        }),
      ),
  },
  view: (h, filter) => {
    const { fallback, disabled } = h.props;
    const query = filter.trim().toLowerCase().replaceAll(" ", "-");

    const matches = query
      ? iconNames
          .filter((name) => name.includes(query))
          .toSorted((a, b) => Number(b === query) - Number(a === query))
      : popular;

    return h.fieldset.class("min-w-0 space-y-3").children(
      h.legend.class("font-medium").children("Icon"),
      h.div.class("flex flex-wrap items-center gap-2").children(
        h.span
          .class(
            "grid size-11 place-items-center rounded-xl bg-accent-soft text-accent-text [&>*]:size-6",
          )
          .children(badge(h, h.props.icon, fallback)),
        h.label
          .class(
            "relative inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-md border border-line bg-surface px-3 font-medium focus-within:ring-2 focus-within:ring-accent",
          )
          .children(
            glyph(h, "upload"),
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
        h.props.icon &&
          h.button
            .attr("type", "button")
            .class(action)
            .disabled(disabled)
            .on("click", Message.ChangedIcon({ icon: null }))
            .children("Reset icon"),
      ),
      h.p
        .attr("id", "image-help")
        .class("text-xs text-ink-muted")
        .children("PNG, JPEG or WebP up to 5 MB."),
      h.input
        .class(input)
        .attrs({ type: "search", placeholder: "Search Lucide icons", "aria-label": "Search icons" })
        .value(filter)
        .on(
          "keydown",
          ({ key, composing }) =>
            key === "Enter" && !composing ? Message.ConfirmedSearch() : undefined,
          { preventDefault: true },
        )
        .disabled(disabled)
        .on("input", ({ value }) => Message.SearchedIcons({ text: value })),
      h.div
        .class(
          "grid grid-cols-[repeat(auto-fill,minmax(2.5rem,1fr))] gap-1 rounded-xl border border-line bg-surface p-2",
        )
        .children(
          matches.slice(0, 48).map((name) =>
            h.label
              .key(name)
              .class(
                "grid min-h-10 cursor-pointer place-items-center rounded-md text-ink-muted hover:bg-canvas has-checked:bg-accent-soft has-checked:text-accent-text has-checked:ring-1 has-checked:ring-accent focus-within:outline-2",
              )
              .attr("title", name)
              .children(
                h.input
                  .class("sr-only")
                  .attrs({ type: "radio", name: "icon", "aria-label": name })
                  .checked(h.props.icon === name)
                  .disabled(disabled)
                  .on("change", () => Message.ChangedIcon({ icon: name })),
                badge(h, name, fallback),
              ),
          ),
          !matches.length &&
            h.p.class("col-span-full p-3 text-ink-muted").children("No matching icons."),
        ),
      h.p
        .attr("role", "status")
        .class("text-xs text-ink-muted")
        .children(
          query
            ? matches.length > 48
              ? "Showing the first 48 results. Refine your search for more."
              : ""
            : "Search the full library by name.",
        ),
    );
  },
});
