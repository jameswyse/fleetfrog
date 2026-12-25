import { Schema } from "effect";
import { Html } from "effect/ui/html";

import { LineNumber } from "@fleetfrog/protocol/domain/history";

import { findIn, highlighted, matchesOf } from "../highlighted.ts";
import { revealMatch } from "../revealMatch.ts";
import { FoundText, SearchText } from "../sessionQueries.ts";
import { fileEdit } from "./FileEdit.ts";
import { readToolInput } from "./readToolInput.ts";

import type { View } from "effect/ui";

import type { InputField, ReadInput } from "./readToolInput.ts";

const longestShort = 160;

const longestUnwrapped = 400;

const wrapping = (text: string) =>
  text.split("\n").some((line) => line.length > longestUnwrapped)
    ? "wrap-anywhere whitespace-pre-wrap"
    : "whitespace-pre";

export function toolOutput<M>(
  h: Html.H<M>,
  { label, text, content }: { label: string; text: string; content: View.Children<M, never> },
) {
  return h.pre
    .attrs({ dir: "auto", tabindex: "0", role: "region", "aria-label": label })
    .class(
      `max-h-96 overflow-auto overscroll-contain rounded-md bg-fill p-3 font-mono text-[0.8125rem] leading-relaxed ${wrapping(text)}`,
    )
    .children(content);
}

function countMatches(texts: ReadonlyArray<string>, phrase: string) {
  let total = 0;

  const earlier = texts.map((text) => {
    const before = total;
    total += matchesOf(text, phrase).length;

    return before;
  });

  return { earlier, total };
}

export const ToolInput = Html.component({
  name: "ToolInput",
  props: Schema.Struct({
    body: Schema.String,
    text: SearchText,
    match: Schema.NullOr(FoundText),
    wanted: Schema.Boolean,
    editedLine: Schema.NullOr(LineNumber),
  }),
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: () => null,
  view: (h) => {
    const { body, text, match, wanted, editedLine } = h.props;
    const { phrase, matches, current } = findIn(body, { text, match });
    const { texts, parts, fields } = readToolInput(body, editedLine);
    const { earlier, total } = countMatches(texts, phrase);
    const textAt = (at: number) => texts[at] ?? "";

    const show = (places: readonly [number, ...number[]]) =>
      highlighted(
        h,
        textAt(places[0]),
        phrase,
        places.map((at) => earlier[at] ?? 0),
      );

    const drawParts = (drawn: ReadInput["parts"], label: string) =>
      drawn.map((part, index) =>
        part.kind === "edit"
          ? fileEdit(h, part, { textAt, show, phrase }).key(String(index))
          : toolOutput(h, {
              label,
              text: textAt(part.text),
              content: show([part.text]),
            }).key(String(index)),
      );

    const drawField = ({ name, value }: InputField) => {
      const [only, ...others] = value;
      const written = only?.kind === "text" && others.length === 0 ? textAt(only.text) : null;
      const short = written !== null && written.length <= longestShort && !written.includes("\n");

      return h.div
        .key(String(name))
        .class(short ? "flex flex-wrap gap-x-3" : "space-y-1")
        .children(
          h.dt
            .attr("dir", "ltr")
            .class("font-mono text-ink-muted")
            .children(show([name])),
          h.dd.class("min-w-0 space-y-2").children(
            short && only?.kind === "text"
              ? h.span
                  .attr("dir", "auto")
                  .class("font-mono wrap-anywhere whitespace-pre-wrap")
                  .children(written === "" ? "Empty" : show([only.text]))
              : drawParts(value, textAt(name)),
          ),
        );
    };

    return h.div
      .onMount(revealMatch({ wanted, text, current }))
      .children(
        total === matches.length
          ? h.div
              .class("space-y-2")
              .children(
                drawParts(parts, "Input"),
                fields.length > 0 &&
                  h.dl.class("space-y-2 text-[0.8125rem]").children(fields.map(drawField)),
              )
          : toolOutput(h, { label: "Input", text: body, content: highlighted(h, body, phrase) }),
      );
  },
});
