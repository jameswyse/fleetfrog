import { Link } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { addressUnder } from "@fleetfrog/protocol/library/libraryItem";

import { headingLinkedBy } from "../../../markdown/documentHeadings.ts";
import { markdownViews } from "../../../markdown/markdownViews.ts";
import { fileBeside } from "../fileBeside.ts";
import { pictureBeside } from "./pictureBeside.ts";

import type { Html, Markdown } from "effect/ui/html";

import type { ShownFile } from "@fleetfrog/protocol/library/shownItem";

import type { Highlighter } from "../../../sessions/highlighted.ts";
import type { PictureSize } from "./measurePictures.ts";
import type { SavedDocument } from "./ReadDocument.ts";

const headingTags = { 1: "h2", 2: "h3", 3: "h4", 4: "h5", 5: "h6", 6: "h6" } as const;

const headingSizes = {
  1: "text-2xl",
  2: "text-xl",
  3: "text-lg",
  4: "text-base",
  5: "text-sm",
  6: "text-sm",
} as const;

const linkClass = "text-accent-text underline underline-offset-2";

function picture<M>(
  h: Html.H<M>,
  { source, alt, size }: { source: string; alt: string; size: PictureSize | undefined },
) {
  const shown = h.img.attrs({ src: source, alt, loading: "lazy", decoding: "async" });

  return size === undefined
    ? shown.class("inline-block h-64 w-full rounded-md object-contain")
    : shown.class("inline-block rounded-md").style({
        width: `min(100%, ${size.width}px, calc(70dvh * ${size.width / size.height}))`,
        aspectRatio: `${size.width} / ${size.height}`,
      });
}

export function documentViews<M>(
  highlighter: Highlighter,
  { headings, pictures }: SavedDocument,
  {
    folder,
    files,
    path,
    linksHeadings,
    drawsDiagrams,
    openFile,
  }: {
    readonly folder: string;
    readonly files: ReadonlyArray<ShownFile>;
    readonly path: string;
    readonly linksHeadings: boolean;
    readonly drawsDiagrams: boolean;
    readonly openFile: (path: string) => M;
  },
): Partial<Markdown.Views<M>> {
  const views = markdownViews<M>(highlighter, { drawsDiagrams });
  const headingIds = new Set(headings.map(({ id }) => id));
  let headingsShown = 0;

  return {
    ...views,
    Heading: (h, { level }, content) => {
      const heading = headings[headingsShown];
      headingsShown += 1;

      return h.div
        .class(`group flex items-baseline gap-2 pt-3 first:pt-0 ${headingSizes[level]}`)
        .children(
          h[headingTags[level]]
            .attrs({ id: heading?.id, tabindex: "-1" })
            .class("min-w-0 scroll-mt-20 font-semibold text-balance")
            .children(content),
          linksHeadings &&
            heading &&
            h.a
              .attrs({
                href: `#${heading.id}`,
                "aria-label": `Link to “${heading.words}”`,
                title: "Link to this heading",
              })
              .class(
                "grid size-6 shrink-0 place-items-center self-center rounded-sm text-ink-muted opacity-0 group-hover:opacity-100 hover:text-ink focus-visible:opacity-100 pointer-coarse:opacity-100 print:hidden",
              )
              .children(Icon(h, Link, "size-3.5")),
        );
    },
    Image: (h, image) => {
      const file = pictureBeside(files, path, image.url);

      if (file === undefined) {
        return views.Image(h, image);
      }

      const source = addressUnder(folder, file.path);

      return picture(h, { source, alt: image.alt, size: pictures[source] });
    },
    Link: (h, link, content) => {
      const heading = headingLinkedBy(link.url);

      if (heading !== null && headingIds.has(heading)) {
        return h.a.attr("href", `#${heading}`).class(linkClass).children(content);
      }

      const file = fileBeside(files, path, link.url);

      return file === undefined
        ? views.Link(h, link, content)
        : h.button
            .attr("type", "button")
            .on("click", openFile(file.path))
            .class(`inline text-start ${linkClass}`)
            .children(content);
    },
  };
}
