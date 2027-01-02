import { Option } from "effect";
import { Link } from "lucide";

import { Icon } from "#/ui/Icon.ts";

import { headingLinkedBy } from "../../../markdown/documentHeadings.ts";
import { markdownViews } from "../../../markdown/markdownViews.ts";
import { wordsIn } from "../../../markdown/tasks.ts";
import { fileBeside } from "../fileBeside.ts";
import { pictureBeside } from "./pictureBeside.ts";

import type { Html, Markdown } from "effect/ui/html";

import type { Highlighter } from "../../../sessions/highlighted.ts";
import type { PictureSize } from "./measurePictures.ts";
import type { SavedDocument } from "./prepareDocument.ts";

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

export const readingPage =
  "space-y-4 px-5 py-6 max-xs:px-3 text-[0.9375rem] leading-relaxed sm:px-8";

export const readingColumn = `mx-auto max-w-3xl ${readingPage}`;

export function picture<M>(
  h: Html.H<M>,
  { source, alt, size }: { source: string; alt: string; size: PictureSize | undefined },
) {
  const shown = h.img.attrs({ src: source, alt, loading: "lazy", decoding: "async" });

  return size === undefined
    ? shown.class("inline-block h-64 w-full rounded-md object-scale-down")
    : shown.class("inline-block rounded-md").style({
        width: `min(100%, ${size.scalable ? "" : `${size.width}px, `}calc(70dvh * ${size.width / size.height}))`,
        aspectRatio: `${size.width} / ${size.height}`,
      });
}

export function documentViews<M>(
  highlighter: Highlighter,
  { headings, pictures, files }: Pick<SavedDocument, "headings" | "pictures" | "files">,
  {
    path,
    linksHeadings,
    drawsDiagrams,
    openFile,
    tick,
  }: {
    readonly path: string;
    readonly linksHeadings: boolean;
    readonly drawsDiagrams: boolean;
    readonly openFile: ((path: string) => M) | null;
    readonly tick: ((item: Markdown.ListItem, done: boolean) => M | undefined) | null;
  },
) {
  const views = markdownViews<M>(highlighter, { drawsDiagrams });
  const headingIds = new Set(headings.map(({ id }) => id));
  let headingsShown = 0;

  return {
    ...views,
    ListItem: (h, item, blocks) =>
      tick === null || Option.isNone(item.checked)
        ? views.ListItem(h, item, blocks)
        : h.li.class("-ms-6 flex list-none gap-2").children(
            h.label
              .class(
                "relative mt-1 size-4 shrink-0 cursor-pointer after:absolute after:-inset-x-2.5 after:-inset-y-1.5",
              )
              .children(
                h.input
                  .attrs({ type: "checkbox", "aria-label": wordsIn(item) || "Task" })
                  .checked(item.checked.value)
                  .on("change", ({ checked }) => tick(item, checked))
                  .class("block size-4 cursor-pointer accent-accent"),
              ),
            h.div.class("min-w-0 space-y-1").children(blocks),
          ),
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

      return picture(h, {
        source: file.address,
        alt: image.alt,
        size: pictures[file.address],
      });
    },
    Link: (h, link, content) => {
      const heading = headingLinkedBy(link.url);

      if (heading !== null && headingIds.has(heading)) {
        return h.a.attr("href", `#${heading}`).class(linkClass).children(content);
      }

      const file = fileBeside(files, path, link.url);

      if (file === undefined) {
        return views.Link(h, link, content);
      }

      return openFile === null
        ? h.span.children(content)
        : h.button
            .attr("type", "button")
            .on("click", openFile(file.path))
            .class(`inline text-start ${linkClass}`)
            .children(content);
    },
  } satisfies Partial<Markdown.Views<M>>;
}
