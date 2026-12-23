import { CopyIconButton } from "#/ui/CopyIconButton.ts";

import { colourCode } from "./colourCode.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { SourceRange } from "@fleetfrog/protocol/transcript/sourceLines";

const backgrounds = { fill: "bg-fill", surface: "bg-surface" } as const;

const names = new Map([
  ["diff", "Diff"],
  ["html", "Markup"],
  ["json", "JSON"],
  ["log", "Log"],
  ["trace", "Stack trace"],
]);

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
    readonly background: keyof typeof backgrounds;
    readonly className?: string;
  },
  content: View.Children<M, never>,
) {
  const marks = matches.map(({ from }) => from).join();

  return h.div
    .class(`overflow-hidden rounded-md border border-line ${backgrounds[background]}`)
    .children(
      h.div
        .class(
          "flex items-center justify-between gap-3 py-0.5 ps-3 pe-1 text-xs leading-normal text-ink-muted",
        )
        .children(
          h.span
            .attr("dir", "ltr")
            .class("min-w-0 truncate" + (info === null ? "" : " font-mono"))
            .children(info ?? names.get(language ?? "") ?? "Code"),
          CopyIconButton(h, { key, props: { label: "Copy code", text: code } }),
        ),
      h.pre
        .attrs({ dir: "ltr", tabindex: "0", role: "region", "aria-label": "Code" })
        .class(
          "overflow-auto overscroll-x-contain px-3 pt-1 pb-3 font-mono text-[0.8125rem] leading-relaxed -outline-offset-2 " +
            className,
        )
        .children(h.code.onMount(colourCode({ code, language, marks })).children(content)),
    );
}
