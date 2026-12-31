import { Icon } from "#/ui/Icon.ts";
import { libraryFileAddress, libraryPreviewAddress } from "@fleetfrog/protocol/library/libraryItem";

import { excerptLines, type ExcerptLine } from "./excerptLines.ts";
import { showsFileCount } from "./libraryLabels.ts";
import { kinds } from "./libraryTypes.ts";
import { pictureFit, pictureFrame } from "./pictureFit.ts";

import type { Html } from "effect/ui/html";

import type { LibraryListing } from "@fleetfrog/protocol/library/libraryItem";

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

export function libraryPicture<M>(
  h: Html.H<M>,
  item: Pick<
    LibraryListing,
    "item" | "version" | "kind" | "files" | "lead" | "excerpt" | "preview" | "filesMissing"
  >,
  options: { readonly available: boolean; readonly iconClass: string },
) {
  const { version, kind, lead, excerpt, preview, filesMissing } = item;
  const readable = options.available && !filesMissing;

  const image = (address: string, fit: string) =>
    h.img
      .key(address)
      .attrs({ src: address, alt: "", loading: "lazy", decoding: "async", draggable: "false" })
      .class(fit);

  if (preview && options.available) {
    return image(libraryPreviewAddress(item.item, version), "size-full object-contain");
  }

  if (excerpt !== null && (kind === "document" || kind === "tasks")) {
    return excerptPage(h, excerpt, showsFileCount(item) ? "several" : "one");
  }

  if (readable && lead.mediaType.startsWith("image/") && lead.size <= largestThumbnail) {
    return image(libraryFileAddress(item.item, version, lead.path), pictureFit(lead));
  }

  return Icon(h, kinds[kind].icon, options.iconClass);
}

export function rowPicture<M>(
  h: Html.H<M>,
  item: Pick<
    LibraryListing,
    "item" | "version" | "kind" | "files" | "lead" | "excerpt" | "preview" | "filesMissing"
  >,
  { available, compact }: { readonly available: boolean; readonly compact: boolean },
) {
  return h.span
    .class(
      pictureFrame +
        " shrink-0 border border-line bg-canvas text-ink-muted " +
        (compact ? "h-7 w-11.5 rounded" : "h-11.5 w-19 rounded-md"),
    )
    .children(libraryPicture(h, item, { available, iconClass: compact ? "size-4" : "size-5" }));
}
