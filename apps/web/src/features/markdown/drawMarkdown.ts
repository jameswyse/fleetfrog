import { Option } from "effect";
import { Markdown } from "effect/ui/html";
import {
  ChevronRight,
  CornerLeftUp,
  Info,
  Lightbulb,
  MessageSquareWarning,
  OctagonAlert,
  TriangleAlert,
} from "lucide";

import { Icon } from "#/ui/Icon.ts";

import { longestExpression, mostExpressions } from "./equations.ts";
import { followedViews } from "./followedViews.ts";
import { markdownViews } from "./markdownViews.ts";
import { equation } from "./math.ts";
import { isAlertKind } from "./readMarkdown.ts";

import type { Html } from "effect/ui/html";
import type { IconNode } from "lucide";

import type { Highlighter } from "../sessions/highlighted.ts";
import type { FollowedDocument } from "./followBlocks.ts";
import type { AlertKind, Footnote, RichDocument } from "./readMarkdown.ts";

const alerts = {
  note: { label: "Note", icon: Info, line: "border-accent", title: "text-accent-text" },
  tip: { label: "Tip", icon: Lightbulb, line: "border-clean", title: "text-clean" },
  important: {
    label: "Important",
    icon: MessageSquareWarning,
    line: "border-sync",
    title: "text-sync",
  },
  warning: {
    label: "Warning",
    icon: TriangleAlert,
    line: "border-changes",
    title: "text-changes",
  },
  caution: { label: "Caution", icon: OctagonAlert, line: "border-danger", title: "text-danger" },
} satisfies Record<
  AlertKind,
  { readonly label: string; readonly icon: IconNode; readonly line: string; readonly title: string }
>;

export const summaryClass =
  "flex w-fit max-w-full cursor-pointer list-none items-start gap-1.5 rounded-sm font-medium [&::-webkit-details-marker]:hidden";

function footnoteViews<M>({ highlight }: Highlighter, anchor: string) {
  const noteId = (place: number) => `${anchor}.note.${place + 1}`;
  const linkId = (place: number, link: string) => `${anchor}.link.${place + 1}.${link}`;

  const label = (h: Html.H<M>, { id, number }: Footnote) =>
    id === String(number) ? highlight(h, id) : String(number);

  return {
    link: (h: Html.H<M>, footnote: Footnote, { place, link }: { place: number; link: string }) =>
      h.sup.class("leading-none").children(
        h.a
          .attrs({
            id: linkId(place, link),
            href: `#${noteId(footnote.noteAt ?? place)}`,
            "aria-label": `Footnote ${footnote.number}`,
          })
          .class("scroll-my-32 px-0.5 text-accent-text underline underline-offset-2")
          .children(label(h, footnote)),
      ),
    note: (
      h: Html.H<M>,
      footnote: Footnote,
      { place, content }: { place: number; content: Markdown.InlineContent<M> },
    ) =>
      h.div
        .attrs({ id: noteId(place), tabindex: "-1", "data-footnote": "" })
        .class(
          "flex scroll-my-32 gap-2 text-sm text-ink-muted [:not([data-footnote])+&]:border-t [:not([data-footnote])+&]:border-line [:not([data-footnote])+&]:pt-3",
        )
        .children(
          h.span.class("min-w-5 shrink-0 text-end tabular-nums").children(label(h, footnote), "."),
          h.div.class("min-w-0 space-y-2").children(content),
          footnote.links > 0 &&
            h.span.class("-my-0.5 flex shrink-0 flex-wrap self-end").children(
              Array.from({ length: footnote.links }, (_, index) =>
                h.a
                  .attrs({
                    href: `#${linkId(place, String(index + 1))}`,
                    "aria-label":
                      footnote.links === 1
                        ? `Back to footnote ${footnote.number} in the text`
                        : `Back to footnote ${footnote.number} in the text, place ${index + 1}`,
                  })
                  .class(
                    "grid size-6 place-items-center rounded-sm text-accent-text hover:bg-fill-hover print:hidden",
                  )
                  .children(Icon(h, CornerLeftUp, "size-3.5 rtl:-scale-x-100")),
              ),
            ),
        ),
  };
}

export function drawMarkdown<M>(
  h: Html.H<M>,
  rich: RichDocument | FollowedDocument,
  {
    highlighter,
    anchor,
    views: originalViews = markdownViews<M>(highlighter, { drawsDiagrams: true }),
    marks,
  }: {
    readonly highlighter: Highlighter;
    readonly anchor: string;
    readonly views?: Partial<Markdown.Views<M>>;
    readonly marks?: {
      readonly islands: Markdown.Islands<M>;
      readonly inlineIslands: Markdown.Islands<M>;
    };
  },
) {
  const { document, footnotes } = rich;
  const { highlight, shown } = highlighter;
  const notes = footnoteViews<M>(highlighter, anchor);
  const matchesBefore: Array<number> = [];

  const islands: Markdown.Islands<M> = {
    ...marks?.islands,
    Alert: (_h, { kind }, blocks) => {
      if (!isAlertKind(kind)) {
        return undefined;
      }

      const { label, icon, line, title } = alerts[kind];

      return h.div
        .attr("role", "note")
        .class(`space-y-1 border-s-2 ps-3 ${line}`)
        .children(
          h.p
            .class(`flex items-center gap-1.5 font-semibold ${title}`)
            .children(Icon(h, icon), h.span.children(highlight(h, label))),
          blocks,
        );
    },
    Summary: (_h, _attributes, blocks) => {
      matchesBefore.push(shown());

      return h.summary
        .class(summaryClass)
        .children(
          Icon(
            h,
            ChevronRight,
            "mt-1 text-ink-muted rtl:-scale-x-100 in-[[open]>summary]:rotate-90",
          ),
          h.div.class("min-w-0").children(blocks.length === 0 ? "Details" : blocks),
        );
    },
    Section: (_h, { open }, [summary, ...blocks]) => {
      const holdsMatch = shown() > (matchesBefore.pop() ?? 0);

      return h.details
        .attr("open", open !== undefined || holdsMatch ? "" : undefined)
        .children(summary, h.div.class("mt-2 space-y-3 ps-5.5").children(blocks));
    },
    Footnote: (_h, { definition = "" }, content) => {
      const place = Number(definition);
      const footnote = footnotes[place];

      return footnote && notes.note(h, footnote, { place, content });
    },
  };

  let equationsDrawn = 0;
  const canDraw = () => !highlighter.phrase && equationsDrawn < mostExpressions;
  const code = originalViews.CodeBlock ?? Markdown.defaultViews.CodeBlock;

  const views: Partial<Markdown.Views<M>> = {
    ...originalViews,
    CodeBlock: (html, node, occurrence) => {
      const { value, language } = node;

      if (
        canDraw() &&
        Option.contains(language, "math") &&
        value.length <= longestExpression &&
        value.trim()
      ) {
        equationsDrawn += 1;

        return equation(html, { expression: value, fallback: value, display: true });
      }

      return code(html, node, occurrence);
    },
  };

  const inlineIslands: Markdown.Islands<M> = {
    ...marks?.inlineIslands,
    Equation: (html, { source = "" }, content) => {
      if (!canDraw()) {
        return html.span.children(content);
      }

      equationsDrawn += 1;
      const display = source.startsWith("$$");
      const width = display ? 2 : 1;

      return equation(html, {
        expression: source.slice(width, -width).trim(),
        display,
        fallback: source,
      });
    },
    FootnoteLink: (_h, { footnote: definition = "", link = "" }) => {
      const place = Number(definition);
      const footnote = footnotes[place];

      return footnote && notes.link(h, footnote, { place, link });
    },
  };

  const drawn =
    "keys" in rich
      ? followedViews(rich, { ...Markdown.defaultViews, ...views }, islands)
      : { views, islands };

  return Markdown.view(h, document, { ...drawn, inlineIslands });
}
