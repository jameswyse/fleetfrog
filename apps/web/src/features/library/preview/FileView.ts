import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { FileX } from "lucide";

import { keepsPlace } from "#/app/scrollPlace.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import { paneLoadingMark } from "#/ui/Loading.ts";
import { UploadedImage } from "@fleetfrog/protocol/domain/uploadedImage";
import { LibraryKind } from "@fleetfrog/protocol/library/libraryFiles";

import { DocumentHeading } from "../../markdown/documentHeadings.ts";
import { linkScroller } from "../../markdown/followLinks.ts";
import { Tick } from "../../markdown/tasks.ts";
import { kinds } from "../libraryTypes.ts";
import { ShownTicks } from "./markdown/MarkdownDocument.ts";
import { MarkdownPreview } from "./markdown/MarkdownPreview.ts";
import { MediaPreview } from "./MediaPreview.ts";
import { WordPreview } from "./office/WordPreview.ts";
import { WorkbookPreview } from "./office/WorkbookPreview.ts";
import { PagePreview } from "./page/PagePreview.ts";
import { PreviewFile } from "./previewFile.ts";
import { modelFormat, type PreviewKind, previewKind } from "./previewKind.ts";
import { openInLibrary, previewNotice } from "./previewNotice.ts";
import { previewAdvice, PreviewPlace } from "./previewPlace.ts";
import { TablePreview } from "./table/TablePreview.ts";
import { TextPreview } from "./TextPreview.ts";

const LazyPdfPreview = Component.lazy("PdfPreview", () =>
  import("./pdf/PdfPreview.ts").then((module) => module.PdfPreview),
);

const LazyModelPreview = Component.lazy("ModelPreview", () =>
  import("./model/ModelPreview.ts").then((module) => module.ModelPreview),
);

const Message = UiSchema.TaggedEnum({
  ChoseFile: { path: Schema.String },
  Pictured: { image: UploadedImage },
  Failed: {},
  Retried: {},
  Measured: { height: Schema.Finite },
  ReadHeadings: { path: Schema.String, headings: Schema.Array(DocumentHeading) },
  Shown: { path: Schema.String, version: Schema.Int, freshly: Schema.Boolean },
  Changed: { path: Schema.String, marked: Schema.Boolean },
  Ticked: { path: Schema.String, tick: Tick },
});

const readingKinds = new Set<PreviewKind>(["markdown", "table", "text", "pdf"]);

const fileName = (path: string) => path.split("/").at(-1) ?? path;

export const FileView = Html.component({
  name: "FileView",
  props: Schema.Struct({
    title: Schema.String,
    kind: LibraryKind,
    icon: Schema.optionalKey(Schema.String),
    file: PreviewFile,
    showsSource: Schema.Boolean,
    firstRowIsData: Schema.Boolean,
    files: Schema.Array(PreviewFile),
    place: PreviewPlace,
    standaloneFrom: Schema.optionalKey(Schema.String),
    pageScrolls: Schema.Boolean,
    wantsPicture: Schema.Boolean,
    ticks: Schema.NullOr(ShownTicks),
  }),
  model: Schema.Null,
  message: Message,
  events: Message,
}).make({
  init: () => null,
  update: {
    ChoseFile: ($, chosen) => $.emit(chosen),
    Pictured: ($, pictured) => $.emit(pictured),
    Failed: ($, failed) => $.emit(failed),
    Retried: ($, retried) => $.emit(retried),
    Measured: ($, measured) => $.emit(measured),
    ReadHeadings: ($, read) => $.emit(read),
    Shown: ($, shown) => $.emit(shown),
    Changed: ($, changed) => $.emit(changed),
    Ticked: ($, ticked) => $.emit(ticked),
  },
  view: (h) => {
    const {
      title,
      kind,
      icon,
      file,
      showsSource,
      firstRowIsData,
      files,
      place,
      pageScrolls,
      wantsPicture,
      ticks,
      standaloneFrom,
    } = h.props;

    const source = file.address;
    const name = fileName(file.path);
    const advice = previewAdvice[place];
    const opened = previewKind(file, place);
    const type = showsSource && (opened === "page" || opened === "table") ? "text" : opened;
    const images = files.filter((other) => previewKind(other) === "image").length;

    const shown = () => {
      if (file.missing) {
        return previewNotice(
          h,
          FileX,
          "This file is missing",
          "It was saved, but it’s no longer in the Library’s folder. Restore the folder from a backup, or save the file again.",
        );
      }

      const unopened = ({ _tag }: { readonly _tag: string }) =>
        _tag === "Failure"
          ? previewNotice(h, kinds[kind].icon, name, `The viewer didn’t load. ${advice.reload}`)
          : paneLoadingMark(h, "Page", "size-full");

      if (type === "none") {
        return previewNotice(
          h,
          kinds[kind].icon,
          name,
          previewKind(file) === "none"
            ? `${formatBytes(file.size)}. There’s no preview for this kind of file. ${advice.open}`
            : `${formatBytes(file.size)}. There’s no preview for this kind of file here. Open it in FleetFrog to read it.`,
          standaloneFrom ? openInLibrary(h, standaloneFrom) : null,
          icon,
        );
      }

      switch (type) {
        case "audio":
        case "image":
        case "video":
          return MediaPreview(h, {
            key: source,
            props: {
              source,
              format: type,
              mediaType: file.mediaType,
              label: images > 1 ? `${title}: ${file.path}` : title,
              fileName: name,
              kind,
              place,
            },
            onEmit: { Failed: () => Message.Failed() },
          });
        case "pdf":
          return LazyPdfPreview(h, {
            key: source,
            props: { address: source, fileName: name, kind, place, wantsPicture },
            onEmit: {
              Pictured: ({ image }) => Message.Pictured({ image }),
              Measured: ({ height }) => Message.Measured({ height }),
              Failed: () => Message.Failed(),
            },
            fallback: unopened,
          });
        case "model":
          return LazyModelPreview(h, {
            key: source,
            props: {
              address: source,
              format: modelFormat(file.mediaType) ?? "stl",
              path: file.path,
              files,
              title,
              fileName: name,
              kind,
              size: file.size,
              place,
              pageScrolls,
              wantsPicture,
            },
            onEmit: {
              Pictured: ({ image }) => Message.Pictured({ image }),
              Failed: () => Message.Failed(),
            },
            fallback: unopened,
          });
        case "page":
          return PagePreview(h, {
            key: source,
            props: {
              source,
              title: `${title}: ${file.path}`,
              fileName: name,
              place,
              ...(standaloneFrom && { standaloneFrom }),
            },
            onEmit: {
              Failed: () => Message.Failed(),
              Retried: () => Message.Retried(),
              Measured: ({ height }) => Message.Measured({ height }),
            },
          });
        case "markdown":
          return MarkdownPreview(h, {
            key: file.path,
            props: { file, files, place, ticks, ...(standaloneFrom && { standaloneFrom }) },
            onEmit: {
              Read: ({ headings }) => Message.ReadHeadings({ path: file.path, headings }),
              Shown: ({ version, freshly }) => Message.Shown({ path: file.path, version, freshly }),
              Changed: ({ marked }) => Message.Changed({ path: file.path, marked }),
              OpenedFile: ({ path }) => Message.ChoseFile({ path }),
              Ticked: ({ tick }) => Message.Ticked({ path: file.path, tick }),
              Failed: () => Message.Failed(),
              Retried: () => Message.Retried(),
              Measured: ({ height }) => Message.Measured({ height }),
            },
          });
        case "table":
          return TablePreview(h, {
            key: file.path,
            props: { file, firstRowIsData, place, ...(standaloneFrom && { standaloneFrom }) },
            onEmit: {
              Failed: () => Message.Failed(),
              Retried: () => Message.Retried(),
              Measured: ({ height }) => Message.Measured({ height }),
            },
          });
        case "workbook":
          return WorkbookPreview(h, {
            key: file.path,
            props: {
              file,
              firstRowIsData,
              kind,
              ...(icon && { icon }),
              ...(standaloneFrom && { standaloneFrom }),
            },
            onEmit: { Retried: () => Message.Retried() },
          });
        case "word":
          return WordPreview(h, {
            key: file.path,
            props: {
              file,
              kind,
              ...(icon && { icon }),
              ...(standaloneFrom && { standaloneFrom }),
            },
            onEmit: {
              Read: ({ headings }) => Message.ReadHeadings({ path: file.path, headings }),
              Retried: () => Message.Retried(),
            },
          });
        case "text":
          return TextPreview(h, {
            key: file.path,
            props: { file, place, ...(standaloneFrom && { standaloneFrom }) },
            onEmit: {
              Changed: ({ marked }) => Message.Changed({ path: file.path, marked }),
              Failed: () => Message.Failed(),
              Retried: () => Message.Retried(),
              Measured: ({ height }) => Message.Measured({ height }),
            },
          });

        default: {
          const _exhaustive: never = type;

          return _exhaustive;
        }
      }
    };

    return h.div
      .key(type === opened ? "shown" : "source")
      .attrs({
        tabindex: "0",
        role: "region",
        "aria-label": file.path,
        [linkScroller]: "",
        [keepsPlace]: "",
      })
      .class(
        "relative min-h-0 flex-1 overflow-auto bg-canvas focus-visible:-outline-offset-2 " +
          (pageScrolls ? "" : "overscroll-contain"),
      )
      .children(
        shown(),
        place === "chat" &&
          readingKinds.has(type) &&
          h.div
            .key("more")
            .attr("aria-hidden", "true")
            .class("more-below " + (type === "pdf" ? "from-canvas" : "from-surface")),
      );
  },
});
