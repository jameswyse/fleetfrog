import { Effect, Predicate, Schema } from "effect";
import { Command, Component, Mount } from "effect/ui";
import { dynamicIconImports, iconNames } from "lucide-react/dynamic";

import { DirectoryIcon } from "@fleetfrog/protocol/dashboard/projectDirectory";

import { icon } from "./directoryIcons.ts";
import { action, input, locked, Message } from "./directoryModel.ts";

import type { Html } from "effect/ui/html";

import type { Model } from "./directoryModel.ts";

const library = new Map(Object.entries(dynamicIconImports));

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

const draw = Mount.make(
  "Directory/icon",
  { args: { name: Schema.String } },
  (element: SVGSVGElement, { name }) =>
    Effect.gen(function* () {
      const load = library.get(name);

      if (load) {
        const data = yield* Effect.tryPromise(load).pipe(Effect.option);

        if (data._tag === "Some") {
          const parts = data.value.__iconData.node.map(([tag, attrs]) => {
            const part = document.createElementNS("http://www.w3.org/2000/svg", tag);

            for (const [key, value] of Object.entries(attrs)) {
              if (key !== "key" && (Predicate.isString(value) || Predicate.isNumber(value))) {
                part.setAttribute(key, String(value));
              }
            }

            return part;
          });

          element.replaceChildren(...parts);
        }
      }

      return Component.noop;
    }),
);

export function badge(h: Html.H<Message>, name: string | null, fallback: "project" | "folder") {
  if (name?.startsWith("data:")) {
    return h.img.class("size-5 shrink-0 rounded-sm object-contain").attrs({ src: name, alt: "" });
  }

  if (!name || !library.has(name)) {
    return icon(h, fallback);
  }

  return h.svg
    .key(name)
    .class("size-5 shrink-0")
    .attrs({
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "2",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
    })
    .onMount(draw({ name }))
    .children(h.path.attr("d", "M5 5h14v14H5z"));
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
            : Message.BadImage(),
        onFailure: () => Message.BadImage(),
      }),
    ),
);

export function iconPicker(h: Html.H<Message>, model: Model) {
  const query = model.iconFilter.trim().toLowerCase().replaceAll(" ", "-");

  const matches = query
    ? iconNames
        .filter((name) => name.includes(query))
        .toSorted((a, b) => Number(b === query) - Number(a === query))
    : popular;

  const fallback = model.page._tag === "Group" ? "folder" : "project";
  const disabled = locked(model);

  return h.fieldset.class("min-w-0 space-y-3").children(
    h.legend.class("font-medium").children("Icon"),
    h.div.class("flex flex-wrap items-center gap-2").children(
      h.span
        .class(
          "grid size-11 place-items-center rounded-xl bg-accent-soft text-accent-text [&>*]:size-6",
        )
        .children(badge(h, model.icon, fallback)),
      h.label
        .class(
          "relative inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-md border border-line bg-surface px-3 font-medium focus-within:ring-2 focus-within:ring-accent",
        )
        .children(
          icon(h, "upload"),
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
      model.icon &&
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
      .value(model.iconFilter)
      .on(
        "keydown",
        ({ key, composing }) =>
          key === "Enter" && !composing ? Message.SearchConfirmed() : undefined,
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
                .checked(model.icon === name)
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
}
