import { Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { CirclePlay, Globe, Layers } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { PickedIcon } from "#/ui/PickedIcon.ts";
import { LibraryKind } from "@fleetfrog/protocol/library/libraryFiles";
import { libraryFileAddress, libraryPreviewAddress } from "@fleetfrog/protocol/library/libraryItem";

import { drawListPicture, listFormat, Pictured } from "./drawListPicture.ts";
import { excerptLines, type ExcerptLine } from "./excerptLines.ts";
import { showsFileCount } from "./libraryLabels.ts";
import { kinds } from "./libraryTypes.ts";
import { ListFormat } from "./preview/model/listPictureRequest.ts";
import { SaveItemPicture } from "./SaveItemPicture.ts";

import type { LibraryEntry } from "@fleetfrog/protocol/library/libraryEntries";

const largestThumbnail = 5_000_000;
const longLine = 44;

const paper = { ink: "#1b1c1b", line: "#c7ccc7", rule: "#e5e9e5", done: "#2f7a45" };

function drawLine<M>(h: Html.H<M>, line: ExcerptLine, index: number, top: number) {
  switch (line.kind) {
    case "heading":
      return h.svgText
        .key(String(index))
        .attrs({
          x: "10",
          y: String(top + 7),
          fill: paper.ink,
          "font-size": index === 0 ? "8" : "6.5",
          "font-weight": "700",
        })
        .children(line.text);

    case "task":
      return h.g.key(String(index)).children(
        h.rect.attrs({
          x: "10",
          y: String(top),
          width: "6",
          height: "6",
          rx: "1.2",
          fill: line.done ? paper.done : paper.rule,
        }),
        line.done &&
          h.path.attrs({
            d: `M11.6 ${top + 3.2}l1.2 1.2 2-2.6`,
            fill: "none",
            stroke: "#ffffff",
            "stroke-width": "1",
          }),
        h.svgText
          .attrs({ x: "20", y: String(top + 5.4), fill: paper.ink, "font-size": "5.5" })
          .children(line.text),
      );
    case "text":
      return h.g.key(String(index)).children(
        h.rect.attrs({
          x: "10",
          y: String(top + 1),
          width: String(Math.round(16 + 84 * Math.min(1, line.text.length / longLine))),
          height: "2.6",
          rx: "1.3",
          fill: paper.line,
        }),
        line.text.length > longLine &&
          h.rect.attrs({
            x: "10",
            y: String(top + 6.5),
            width: String(
              Math.round(16 + 84 * Math.min(1, (line.text.length - longLine) / longLine)),
            ),
            height: "2.6",
            rx: "1.3",
            fill: paper.line,
          }),
      );

    default: {
      const _exhaustive: never = line;

      return _exhaustive;
    }
  }
}

function lineHeight(line: ExcerptLine) {
  if (line.kind === "text") {
    return line.text.length > longLine ? 14 : 8;
  }

  return line.kind === "heading" ? 13 : 11;
}

function excerptPage<M>(h: Html.H<M>, excerpt: string, pages: "one" | "several") {
  const lines = excerptLines(excerpt);

  const tops = lines.map((_, index) =>
    lines.slice(0, index).reduce((top, line) => top + lineHeight(line), 11),
  );

  return h.svg
    .attrs({ viewBox: "0 0 180 108", preserveAspectRatio: "xMidYMin slice", "aria-hidden": "true" })
    .class("size-full bg-[#f4f6f4]")
    .children(
      pages === "several" &&
        [
          { inset: 40, top: 5 },
          { inset: 35, top: 10 },
          { inset: 30, top: 15 },
        ].map(({ inset, top }) =>
          h.rect.key(String(inset)).attrs({
            x: String(inset),
            y: String(top),
            width: String(180 - 2 * inset),
            height: "120",
            rx: "2",
            fill: "#ffffff",
            stroke: paper.line,
            "stroke-width": "0.75",
          }),
        ),
      h.svg
        .attrs({ x: "30", y: pages === "several" ? "15" : "7", width: "120", height: "120" })
        .children(
          h.rect.attrs({ width: "120", height: "120", rx: "2", fill: "#ffffff" }),
          lines.map((line, index) => drawLine(h, line, index, tops[index] ?? 0)),
        ),
    );
}

export function fileIcon<M>(
  h: Html.H<M>,
  kind: LibraryKind | "session",
  size: string,
  chosen?: { readonly key: string; readonly icon: string | null | undefined },
) {
  const className = "library-file-icon " + size;

  if (chosen?.icon) {
    return PickedIcon(h, { key: chosen.key, icon: chosen.icon, fallback: "file", className });
  }

  if (kind === "session") {
    return Icon(h, Layers, className);
  }

  if (kind === "video") {
    return Icon(h, CirclePlay, className + " [&>path]:fill-current");
  }

  return Icon(h, kind === "website" ? Globe : kinds[kind].icon, className);
}

const Thumbnail = Html.component({
  name: "LibraryThumbnail",
  props: Schema.Struct({
    src: Schema.String,
    kind: LibraryKind,
    size: Schema.String,
    icon: Schema.optionalKey(Schema.String),
  }),
  model: Schema.Boolean,
  message: Schema.Boolean,
}).make({
  init: () => false,
  update: (_, failed) => failed,
  view: (h, failed) => {
    const { src, kind, size, icon } = h.props;

    return failed
      ? fileIcon(h, kind, size, { key: "icon", icon })
      : h.img
          .attrs({ src, alt: "", loading: "lazy", decoding: "async", draggable: "false" })
          .class("size-full object-cover")
          .on("error", true);
  },
});

const PictureMessage = UiSchema.TaggedEnum(Pictured);

const ModelPicture = Html.component({
  name: "LibraryModelPicture",
  props: Schema.Struct({
    owner: Schema.String,
    item: Schema.String,
    version: Schema.Int,
    address: Schema.String,
    format: ListFormat,
    kind: LibraryKind,
    size: Schema.String,
    icon: Schema.optionalKey(Schema.String),
  }),
  model: Schema.Null,
  message: PictureMessage,
}).make({
  init: () => null,
  update: {
    Pictured: ($, { image }) => {
      const { owner, item, version } = $.props;

      return $.run(SaveItemPicture.make({ owner, item, version, image }).pipe(Command.asNoop));
    },
  },
  view: (h) => {
    const { address, format, kind, size, icon } = h.props;

    return h.span
      .class("contents")
      .onMount(drawListPicture({ address, format }))
      .children(fileIcon(h, kind, size, { key: "icon", icon }));
  },
});

export function libraryPicture<M>(
  h: Html.H<M>,
  { id, contents, icon }: Pick<LibraryEntry, "id" | "contents" | "icon">,
  {
    compact,
    session,
    size,
    drawsFor,
  }: { compact: boolean; session: boolean; size: string; drawsFor?: string | undefined },
) {
  if (session) {
    return fileIcon(h, "session", size);
  }

  const chosen = { key: "icon-" + id, icon };

  if (compact || !contents) {
    return fileIcon(h, contents?.kind ?? "file", size, chosen);
  }

  const { kind, version, lead, excerpt, preview, missing } = contents;

  const image = (src: string) =>
    Thumbnail(h, { key: kind + src, props: { src, kind, size, ...(icon && { icon }) } });

  if (preview) {
    return image(libraryPreviewAddress(id, version));
  }

  if (excerpt !== null && (kind === "document" || kind === "tasks")) {
    return excerptPage(h, excerpt, showsFileCount(contents) ? "several" : "one");
  }

  if (!missing && lead?.mediaType.startsWith("image/") && lead.size <= largestThumbnail) {
    return image(libraryFileAddress(id, version, lead.path));
  }

  const format = drawsFor === undefined || missing || !lead ? undefined : listFormat(lead);

  if (drawsFor !== undefined && lead && format !== undefined) {
    return ModelPicture(h, {
      key: `model-${id}-${version}`,
      props: {
        owner: drawsFor,
        item: id,
        version,
        address: libraryFileAddress(id, version, lead.path),
        format,
        kind,
        size,
        ...(icon && { icon }),
      },
    });
  }

  return fileIcon(h, kind, size, chosen);
}
