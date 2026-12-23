import { Schema } from "effect";
import { Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { CloudOff, FileX, Maximize, Minimize } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { UploadedImage } from "@fleetfrog/protocol/domain/uploadedImage";
import { LibraryKind } from "@fleetfrog/protocol/library/libraryFiles";
import {
  addressUnder,
  libraryFolderAddress,
  LibraryItem,
} from "@fleetfrog/protocol/library/libraryItem";

import { refreshItem } from "../libraryQueries.ts";
import { FileView } from "./FileView.ts";
import { fillScreen, previewFrame } from "./fillScreen.ts";
import { previewKind } from "./previewKind.ts";
import { previewNotice } from "./previewNotice.ts";

import type { ShownFile } from "@fleetfrog/protocol/library/shownItem";

const Message = UiSchema.TaggedEnum({
  Pictured: { image: UploadedImage },
  ChoseFile: { path: Schema.String },
  Retried: {},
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

function imageStrip(
  h: Html.H<Message>,
  images: ReadonlyArray<ShownFile>,
  shown: string,
  folder: string,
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
                    .attrs({
                      src: addressUnder(folder, path),
                      alt: "",
                      loading: "lazy",
                      decoding: "async",
                    })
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
    Retried: ($) => $.run(refreshItem.make({})),
    ChangedScreen: ($, { supported, filled }) => $.evolve({ supported, filled }),
  },
  view: (h, { supported, filled }) => {
    const { item, title, kind, version, path, files, available, wantsPicture } = h.props;
    const folder = libraryFolderAddress(item, version);
    const file = files.find((other) => other.path === path) ?? files[0];
    const images = files.filter((other) => previewKind(other) === "image");
    const position = images.findIndex((other) => other.path === file.path);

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
        available
          ? FileView(h, {
              props: {
                folder,
                title,
                kind,
                file,
                files,
                place: "dashboard",
                pageScrolls: false,
                wantsPicture,
              },
              onEmit: {
                ChoseFile: ({ path: chosen }) => Message.ChoseFile({ path: chosen }),
                Pictured: ({ image }) => Message.Pictured({ image }),
                Failed: () => undefined,
                Retried: () => Message.Retried(),
                Measured: () => undefined,
              },
            })
          : h.div
              .key("unavailable")
              .class("min-h-0 flex-1 overflow-auto overscroll-contain bg-canvas")
              .children(
                previewNotice(
                  h,
                  CloudOff,
                  "Preview unavailable",
                  "The Library’s files are unavailable. The item’s details are still here.",
                ),
              ),
        available &&
          position !== -1 &&
          images.length > 1 &&
          imageStrip(h, images, file.path, folder),
      );
  },
});
