import { CopyIconButton } from "#/ui/CopyIconButton.ts";

import { colourCode } from "./colourCode.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { SourceRange } from "@fleetfrog/protocol/transcript/sourceLines";

const backgrounds = { fill: "bg-fill", surface: "bg-surface" } as const;

type Background = keyof typeof backgrounds;

const names = new Map([
  ["diff", "Diff"],
  ["html", "Markup"],
  ["json", "JSON"],
  ["log", "Log"],
  ["trace", "Stack trace"],
]);

export function codeFrame<M>(
  h: Html.H<M>,
  {
    label,
    code,
    key,
    background,
    buttons = [],
  }: {
    readonly label: View.Content<M>;
    readonly code: string;
    readonly key: string;
    readonly background: Background;
    readonly buttons?: View.Children<M, never>;
  },
  content: View.Children<M, never>,
) {
  return h.div
    .class(`overflow-hidden rounded-md border border-line ${backgrounds[background]}`)
    .children(
      h.div
        .class(
          "flex items-center justify-between gap-3 py-0.5 ps-3 pe-1 text-xs leading-normal text-ink-muted",
        )
        .children(
          label,
          h.div
            .class("flex shrink-0 items-center gap-2")
            .children(
              buttons,
              CopyIconButton(h, { key, props: { label: "Copy code", text: code } }),
            ),
        ),
      content,
    );
}

export function codeText<M>(
  h: Html.H<M>,
  {
    code,
    language,
    marks = "",
    className = "",
  }: {
    readonly code: string;
    readonly language: string | null;
    readonly marks?: string;
    readonly className?: string;
  },
  content: View.Children<M, never>,
) {
  return h.pre
    .attrs({ dir: "ltr", tabindex: "0", role: "region", "aria-label": "Code" })
    .class(
      "overflow-auto overscroll-x-contain px-3 pt-1 pb-3 font-mono text-[0.8125rem] leading-relaxed -outline-offset-2 " +
        className,
    )
    .children(h.code.onMount(colourCode({ code, language, marks })).children(content));
}

export function codeBlock<M>(
  h: Html.H<M>,
  {
    code,
    language,
    info,
    key,
    matches,
    background,
    className = "",
  }: {
    readonly code: string;
    readonly language: string | null;
    readonly info: string | View.Content<M> | null;
    readonly key: string;
    readonly matches: ReadonlyArray<SourceRange>;
    readonly background: Background;
    readonly className?: string;
  },
  content: View.Children<M, never>,
) {
  return codeFrame(
    h,
    {
      label: h.span
        .attr("dir", "ltr")
        .class("min-w-0 truncate" + (info === null ? "" : " font-mono"))
        .children(info ?? names.get(language ?? "") ?? "Code"),
      code,
      key,
      background,
    },
    [
      codeText(
        h,
        { code, language, marks: matches.map(({ from }) => from).join(), className },
        content,
      ),
    ],
  );
}
