import { Schema } from "effect";
import { Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { CloudOff, FileX, Maximize, Minimize } from "lucide";

import { formatBytes } from "#/ui/formatBytes.ts";
import { Icon } from "#/ui/Icon.ts";
import { UploadedImage } from "@fleetfrog/protocol/domain/uploadedImage";
import { LibraryKind } from "@fleetfrog/protocol/library/libraryFiles";
import { libraryFileAddress, LibraryItem } from "@fleetfrog/protocol/library/libraryItem";

import { kinds } from "../libraryTypes.ts";
import { fillScreen, previewFrame } from "./fillScreen.ts";
import { MediaPreview } from "./MediaPreview.ts";
import { previewKind } from "./previewKind.ts";
import { previewLoading, previewNotice } from "./previewNotice.ts";
import { TextPreview } from "./TextPreview.ts";

import type { ItemFile } from "./fileBeside.ts";

const LazyPdfPreview = Component.lazy("PdfPreview", () =>
  import("./pdf/PdfPreview.ts").then((module) => module.PdfPreview),
);

const LazyModelPreview = Component.lazy("ModelPreview", () =>
  import("./model/ModelPreview.ts").then((module) => module.ModelPreview),
);

const Message = UiSchema.TaggedEnum({
  Pictured: { image: UploadedImage },
  ChoseFile: { path: Schema.String },
  ChangedScreen: { supported: Schema.Boolean, filled: Schema.Boolean },
});
type Message = typeof Message.Type;

const Events = UiSchema.TaggedEnum({
  ChoseFile: { path: Schema.String },
  Pictured: { image: UploadedImage },
});

export const frameSize =
  "rounded-xl border h-[60dvh] min-h-80 lg:h-[calc(100dvh-var(--app-header-height)-8.75rem)]";

export const frameClass = "flex min-w-0 flex-col overflow-hidden border-line bg-surface ";

const fileName = (path: string) => path.split("/").at(-1) ?? path;

function imageStrip(
  h: Html.H<Message>,
  images: ReadonlyArray<ItemFile>,
  shown: string,
  address: (path: string) => string,
) {
  return h.ul
    .key("images")
    .attr("aria-label", "Images")
    .class(
      "flex shrink-0 gap-2 overflow-x-auto overscroll-x-contain border-t border-line bg-surface p-2.5",
    )
    .children(
      images.map(({ path, missing }) =>
        h.li.key(path).children(
          h.button
            .attrs({
              type: "button",
              "aria-label": `Show ${path}`,
              "aria-current": path === shown ? "true" : undefined,
              title: path,
            })
            .on("click", Message.ChoseFile({ path }))
            .class(
              "grid h-14 w-20 place-items-center overflow-hidden rounded-md border border-line bg-canvas text-ink-muted hover:border-ink-muted aria-[current=true]:border-accent aria-[current=true]:outline-1 aria-[current=true]:outline-accent",
            )
            .children(
              missing
                ? Icon(h, FileX, "size-5")
                : h.img
                    .attrs({ src: address(path), alt: "", loading: "lazy", decoding: "async" })
                    .class("size-full object-cover"),
            ),
        ),
      ),
    );
}

export const FilePreview = Html.component({
  name: "FilePreview",
  props: Schema.Struct({
    item: Schema.String,
    title: Schema.String,
    kind: LibraryKind,
    version: Schema.Int,
    path: Schema.String,
    files: LibraryItem.fields.shown.fields.files,
    available: Schema.Boolean,
    wantsPicture: Schema.Boolean,
  }),
  model: Schema.Struct({
    supported: Schema.Boolean,
    filled: Schema.Boolean,
  }),
  message: Message,
  events: Events,
}).make({
  init: () => ({ supported: false, filled: false }),
  update: {
    ChoseFile: ($, { path }) => $.emit(Events.ChoseFile({ path })),
    Pictured: ($, { image }) => $.emit(Events.Pictured({ image })),
    ChangedScreen: ($, { supported, filled }) => $.evolve({ supported, filled }),
  },
  view: (h, { supported, filled }) => {
    const { item, title, kind, version, path, files, available, wantsPicture } = h.props;
    const address = (name: string) => libraryFileAddress(item, version, name);
    const file = files.find((other) => other.path === path) ?? files[0];
    const source = address(file.path);
    const images = files.filter((other) => previewKind(other) === "image");
    const position = images.findIndex((other) => other.path === file.path);

    const shown = () => {
      if (!available) {
        return previewNotice(
          h,
          CloudOff,
          "Preview unavailable",
          "The Library’s files are unavailable. The item’s details are still here.",
        );
      }

      if (file.missing) {
        return previewNotice(
          h,
          FileX,
          "This file is missing",
          "It was saved, but it’s no longer in the Library’s folder. Restore the folder from a backup, or save the file again.",
        );
      }

      const type = previewKind(file);

      const unopened = ({ _tag }: { readonly _tag: string }) =>
        _tag === "Failure"
          ? previewNotice(
              h,
              kinds[kind].icon,
              fileName(file.path),
              "The viewer didn’t load. Reload the page to try again, or download the file.",
            )
          : previewLoading(h);

      if (type === "none") {
        return previewNotice(
          h,
          kinds[kind].icon,
          fileName(file.path),
          `${formatBytes(file.size)}. There’s no preview for this kind of file. Download it to open it.`,
        );
      }

      switch (type) {
        case "image":
        case "video":
          return MediaPreview(h, {
            key: source,
            props: {
              source,
              format: type,
              label: images.length > 1 ? `${title}: ${file.path}` : title,
              fileName: fileName(file.path),
              kind,
            },
          });
        case "pdf":
          return LazyPdfPreview(h, {
            key: source,
            props: { address: source, fileName: fileName(file.path), kind, wantsPicture },
            onEmit: { Pictured: ({ image }) => Message.Pictured({ image }) },
            fallback: unopened,
          });
        case "model":
          return LazyModelPreview(h, {
            key: source,
            props: {
              address: source,
              format: file.mediaType === "model/3mf" ? "3mf" : "stl",
              title,
              fileName: fileName(file.path),
              kind,
              size: file.size,
              wantsPicture,
            },
            onEmit: { Pictured: ({ image }) => Message.Pictured({ image }) },
            fallback: unopened,
          });
        case "markdown":
        case "text":
          return TextPreview(h, {
            key: source,
            props: { item, version, path: file.path, size: file.size, format: type, files },
            onEmit: { OpenedFile: (opened) => Message.ChoseFile({ path: opened.path }) },
          });

        default: {
          const _exhaustive: never = type;

          return _exhaustive;
        }
      }
    };

    return h.section
      .attrs({ "aria-label": "Preview", [previewFrame]: "" })
      .class(frameClass + (filled ? "size-full" : frameSize))
      .children(
        h.div
          .key("bar")
          .class("flex h-11 shrink-0 items-center gap-3 border-b border-line ps-4 pe-1.5")
          .children(
            h.p
              .attrs({ dir: "ltr", title: file.path })
              .class("min-w-0 flex-1 truncate text-[0.8125rem] text-ink-muted")
              .children(file.path),
            images.length > 1 &&
              position !== -1 &&
              h.p
                .class("shrink-0 text-[0.8125rem] text-ink-muted tabular-nums")
                .children(`${position + 1} of ${images.length}`),
            h.button
              .attrs({
                type: "button",
                "aria-label": filled ? "Leave full screen" : "Fill the screen",
                title: filled ? "Leave full screen" : "Fill the screen",
              })
              .class(
                "grid size-8 shrink-0 place-items-center rounded-md text-ink-muted hover:bg-surface-raised hover:text-ink " +
                  (supported ? "" : "invisible"),
              )
              .onMount(fillScreen().pipe(Mount.map((state) => Message.ChangedScreen(state))))
              .children(Icon(h, filled ? Minimize : Maximize)),
          ),
        h.div
          .key("shown")
          .attrs({ tabindex: "0", role: "region", "aria-label": file.path })
          .class(
            "min-h-0 flex-1 overflow-auto overscroll-contain bg-canvas focus-visible:-outline-offset-2",
          )
          .children(shown()),
        available &&
          position !== -1 &&
          images.length > 1 &&
          imageStrip(h, images, file.path, address),
      );
  },
});
