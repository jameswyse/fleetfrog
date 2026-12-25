import { ChevronRight } from "lucide";

import { Icon } from "#/ui/Icon.ts";

import { drawMarkdown, summaryClass } from "../../markdown/drawMarkdown.ts";
import { followLinks } from "../../markdown/followLinks.ts";
import { countingHighlighter } from "../../sessions/highlighted.ts";
import { documentViews } from "../preview/markdown/documentViews.ts";
import { comparedLines } from "./comparedLines.ts";
import { compareText } from "./compareText.ts";

import type { Html, Markdown } from "effect/ui/html";

import type { SavedDocument } from "../preview/markdown/prepareDocument.ts";
import type { ComparedDocuments } from "./ReadDocuments.ts";

const blockClass =
  "relative space-y-3 rounded-md py-2 ps-8 pe-3 no-underline in-[li]:py-0 before:absolute before:start-3 before:font-semibold ";

const wordClass = "rounded-xs box-decoration-clone px-0.5 ";

export function comparedDocument<M>(
  h: Html.H<M>,
  { before, after, compared }: typeof ComparedDocuments.Type,
  paths: { readonly before: string; readonly after: string },
) {
  const highlighter = countingHighlighter("");

  const viewsOf = (saved: SavedDocument, path: string) =>
    documentViews<M>(
      highlighter,
      { ...saved, headings: [] },
      { path, linksHeadings: false, drawsDiagrams: true, openFile: null, tick: null },
    );

  const [earlier, later] = [viewsOf(before, paths.before), viewsOf(after, paths.after)];

  const islands: Markdown.Islands<M> = {
    Removed: (_h, _attributes, blocks) =>
      h.del
        .class(blockClass + "block bg-deleted/12 before:text-deleted before:content-['−']")
        .children(blocks),
    Added: (_h, _attributes, blocks) =>
      h.ins
        .class(blockClass + "block bg-inserted/12 before:text-inserted before:content-['+']")
        .children(blocks),
    ChangedCode: (_h, { before: old = "", after: current = "" }) =>
      h.pre
        .attr("dir", "ltr")
        .class(
          "overflow-hidden rounded-md border border-line py-1 font-mono text-[0.8125rem] leading-relaxed wrap-anywhere whitespace-pre-wrap",
        )
        .children(comparedLines(h, compareText(old, current))),
    Unchanged: (_h, { count }, blocks) =>
      h.details.children(
        h.summary
          .class(summaryClass + " text-[0.8125rem] text-ink-muted hover:text-ink")
          .children(
            Icon(h, ChevronRight, "mt-0.5 rtl:-scale-x-100 in-[[open]>summary]:rotate-90"),
            `${count} unchanged parts`,
          ),
        h.div.class("mt-3 space-y-3").children(blocks),
      ),
  };

  const inlineIslands: Markdown.Islands<M> = {
    Removed: (_h, _attributes, words) =>
      h.del.class(wordClass + "bg-deleted/25 line-through").children(words),
    Added: (_h, _attributes, words) =>
      h.ins.class(wordClass + "bg-inserted/25 underline underline-offset-3").children(words),
  };

  return drawMarkdown(h, compared, {
    highlighter,
    anchor: h.id("document"),
    marks: { islands, inlineIslands },
    views: {
      ...later,
      Image: (_h, image) => (compared.earlierPictures.has(image) ? earlier : later).Image(h, image),
    },
  })
    .attr("dir", "auto")
    .class("space-y-3 wrap-break-word")
    .onMount(followLinks({ changesAddress: false }));
}
