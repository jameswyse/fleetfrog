import { Schema } from "effect";
import { Html } from "effect/ui/html";

import { Count } from "@fleetfrog/protocol/domain/count";

import { findIn, hasMatch, highlighted } from "./highlighted.ts";
import { revealMatch } from "./revealMatch.ts";
import { SearchText } from "./sessionQueries.ts";
import { inputFields } from "./toolInput.ts";

import type { View } from "effect/ui";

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

export const ToolInput = Html.component({
  name: "ToolInput",
  props: Schema.Struct({
    body: Schema.String,
    text: SearchText,
    match: Schema.NullOr(Count),
    wanted: Schema.Boolean,
  }),
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: () => null,
  view: (h) => {
    const { body, text, match, wanted } = h.props;
    const { phrase, current } = findIn(body, { text, match });
    const fields = inputFields(body);

    const hidesMatch =
      hasMatch(body, phrase) &&
      !fields?.some(({ name, value }) => hasMatch(name, phrase) || hasMatch(value, phrase));

    return h.div.onMount(revealMatch({ wanted, text, current })).children(
      fields === null || hidesMatch
        ? toolOutput(h, { label: "Input", text: body, content: highlighted(h, body, phrase) })
        : h.dl.class("space-y-2 text-[0.8125rem]").children(
            fields.map(({ name, value, short }) =>
              h.div
                .key(name)
                .class(short ? "flex flex-wrap gap-x-3" : "space-y-1")
                .children(
                  h.dt
                    .attr("dir", "ltr")
                    .class("font-mono text-ink-muted")
                    .children(highlighted(h, name, phrase)),
                  h.dd.class("min-w-0").children(
                    short
                      ? h.span
                          .attr("dir", "auto")
                          .class("font-mono wrap-anywhere whitespace-pre-wrap")
                          .children(value === "" ? "Empty" : highlighted(h, value, phrase))
                      : toolOutput(h, {
                          label: name,
                          text: value,
                          content: highlighted(h, value, phrase),
                        }),
                  ),
                ),
            ),
          ),
    );
  },
});
