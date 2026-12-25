import { Schema } from "effect";
import { Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { AppWindow, CloudOff, CodeXml, FileX, Maximize, Minimize } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { UploadedImage } from "@fleetfrog/protocol/domain/uploadedImage";
import { LibraryKind } from "@fleetfrog/protocol/library/libraryFiles";
import {
  addressUnder,
  libraryFolderAddress,
  LibraryItem,
} from "@fleetfrog/protocol/library/libraryItem";

import { DocumentHeading } from "../../markdown/documentHeadings.ts";
import { refreshItem } from "../libraryQueries.ts";
import { FileView } from "./FileView.ts";
import { fillScreen, previewFrame } from "./fillScreen.ts";
import { needsOutline, OutlineMenu } from "./markdown/OutlineMenu.ts";
import { ScriptsOffer } from "./page/ScriptsOffer.ts";
import { previewKind } from "./previewKind.ts";
import { previewNotice } from "./previewNotice.ts";

import type { View } from "effect/ui";

import type { ShownFile } from "@fleetfrog/protocol/library/shownItem";

const Message = UiSchema.TaggedEnum({
  Pictured: { image: UploadedImage },
  ChoseFile: { path: Schema.String },
  Retried: {},
  ShowedSource: { path: Schema.String },
  ShowedPage: {},
  ChangedScreen: { filled: Schema.Boolean },
  ReadHeadings: { source: Schema.String, headings: Schema.Array(DocumentHeading) },
  ToggledOutline: { open: Schema.Boolean },
});
type Message = typeof Message.Type;

const Events = UiSchema.TaggedEnum({
  ChoseFile: { path: Schema.String },
  Pictured: { image: UploadedImage },
});

const frameClass = "flex size-full flex-col overflow-hidden border-line bg-surface text-ink ";

const barButton =
  "grid size-8 shrink-0 place-items-center rounded-md text-ink-muted hover:bg-surface-raised hover:text-ink pointer-coarse:size-10";

const insetClass = "rounded-xl border";

function previewSpace<M, R>(h: Html.H<M>, preview: View.Content<M, R>) {
  return h.div
    .class("h-[60dvh] min-h-80 min-w-0 lg:h-[calc(100dvh-var(--app-header-height)-8.75rem)]")
    .children(preview);
}

export function loadingFrame<M>(h: Html.H<M>, mark: View.Content<M>) {
  return previewSpace(h, h.div.class(frameClass + insetClass).children(mark));
}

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
    filled: Schema.Boolean,
    sourceOf: Schema.NullOr(Schema.String),
    outline: Schema.Struct({
      source: Schema.NullOr(Schema.String),
      headings: Schema.Array(DocumentHeading),
      open: Schema.Boolean,
    }),
  }),
  message: Message,
  events: Events,
}).make({
  init: () => ({
    filled: false,
    sourceOf: null,
    outline: { source: null, headings: [], open: false },
  }),
  update: {
    ChoseFile: ($, { path }) => $.emit(Events.ChoseFile({ path })),
    Pictured: ($, { image }) => $.emit(Events.Pictured({ image })),
    Retried: ($) => $.run(refreshItem.make({})),
    ShowedSource: ($, { path }) => $.evolve({ sourceOf: path }),
    ShowedPage: ($) => $.evolve({ sourceOf: null }),
    ChangedScreen: ($, { filled }) => $.evolve({ filled }),
    ReadHeadings: ($, { source, headings }) =>
      $.evolve({ outline: { source, headings, open: false } }),
    ToggledOutline: ($, { open }) => $.evolve({ outline: { ...$.model.outline, open } }),
  },
  view: (h, { filled, sourceOf, outline }) => {
    const { item, title, kind, version, path, files, available, wantsPicture } = h.props;
    const folder = libraryFolderAddress(item, version);
    const file = files.find((other) => other.path === path) ?? files[0];
    const images = files.filter((other) => previewKind(other) === "image");
    const showsSource = sourceOf === file.path;
    const isPage = available && !file.missing && previewKind(file) === "page";
    const position = images.findIndex((other) => other.path === file.path);

    const hasOutline =
      available &&
      outline.source === addressUnder(folder, file.path) &&
      needsOutline(outline.headings, file.size);

    const frame = h.section
      .attrs({ "aria-label": "Preview", [previewFrame]: "" })
      .class(frameClass + (filled ? "" : insetClass))
      .children(
        h.div
          .key("bar")
          .class(
            "flex min-h-11 shrink-0 items-center gap-3 border-b border-line ps-4 pe-1.5 max-xs:flex-wrap max-xs:gap-x-2 max-xs:gap-y-0",
          )
          .children(
            h.p
              .attrs({ dir: "ltr", title: file.path })
              .class("min-w-0 flex-1 truncate text-[0.8125rem] text-ink-muted max-xs:basis-full")
              .children(file.path),
            images.length > 1 &&
              position !== -1 &&
              h.p
                .class("shrink-0 text-[0.8125rem] text-ink-muted tabular-nums")
                .children(`${position + 1} of ${images.length}`),
            hasOutline &&
              OutlineMenu(h, {
                headings: outline.headings,
                open: outline.open,
                onOpenChange: (open) => Message.ToggledOutline({ open }),
                triggerClass: barButton,
              }),
            isPage &&
              h.button
                .key("source")
                .attrs({
                  type: "button",
                  "aria-label": showsSource ? "Show the page" : "Show the source",
                  title: showsSource ? "Show the page" : "Show the source",
                })
                .on(
                  "click",
                  showsSource ? Message.ShowedPage() : Message.ShowedSource({ path: file.path }),
                )
                .class(barButton)
                .children(Icon(h, showsSource ? AppWindow : CodeXml)),
            h.button
              .key("screen")
              .attrs({
                type: "button",
                "aria-label": filled ? "Leave full screen" : "Fill the screen",
                title: filled ? "Leave full screen" : "Fill the screen",
              })
              .class(barButton)
              .onMount(
                fillScreen().pipe(Mount.map((fills) => Message.ChangedScreen({ filled: fills }))),
              )
              .children(Icon(h, filled ? Minimize : Maximize)),
          ),
        available
          ? FileView(h, {
              props: {
                folder,
                title,
                kind,
                file,
                showsSource,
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
                ReadHeadings: ({ source, headings }) => Message.ReadHeadings({ source, headings }),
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
        isPage &&
          !showsSource &&
          ScriptsOffer(h, { key: "scripts", props: { source: addressUnder(folder, file.path) } }),
        available &&
          position !== -1 &&
          images.length > 1 &&
          imageStrip(h, images, file.path, folder),
      );

    return previewSpace(h, frame);
  },
});
