import { Predicate } from "effect";
import { Html } from "effect/ui/html";

import { Button } from "#/ui/Button.ts";

import { lineContent } from "../compare/comparedLines.ts";
import { markWords } from "../compare/compareText.ts";

import type { Choice, Review } from "./draftMerge.ts";

export const reviewHeading = Html.ref("Choose changes", "h3");

const sample = "whitespace-pre-wrap wrap-anywhere font-mono text-[0.8125rem] leading-relaxed";

export function reviewChanges<M>(
  h: Html.H<M>,
  { parts, choices, position, version }: Review,
  options: {
    readonly saving: boolean;
    readonly locked: boolean;
    readonly stale: boolean;
    readonly onChoose: (index: number, choice: typeof Choice.Type) => M;
    readonly onMove: (position: number) => M;
    readonly back: M;
    readonly save: M;
  },
) {
  const differences = parts.flatMap((part, index) =>
    Predicate.isString(part) ? [] : [{ ...part, index }],
  );

  const change = differences[position];

  if (!change) {
    return null;
  }

  const { original, line, index } = change;
  const last = position === differences.length - 1;
  const { saving, locked, stale, onChoose, onMove, back, save } = options;
  const ending = (text: string) => /[\r\n]$/u.test(text);

  return h.div.class("flex min-h-0 flex-1 flex-col").children(
    h.div
      .class("flex items-center justify-between gap-3 border-b border-line px-4 py-2")
      .children(
        h.h3
          .ref(reviewHeading)
          .attr("tabindex", "-1")
          .class("font-semibold")
          .children("Choose changes"),
        Button(h, { size: "compact", onPress: back, disabled: saving }).children("Back to draft"),
      ),
    h.div
      .key(String(position))
      .class("min-h-0 flex-1 overflow-auto overscroll-contain")
      .children(
        h.div.class("mx-auto max-w-4xl space-y-4 p-4 sm:space-y-6 sm:p-6").children(
          h.fieldset.class("min-w-0 space-y-3").children(
            h.legend
              .class("mb-2 font-semibold")
              .children(`Change ${position + 1} of ${differences.length} · Line ${line}`),
            original !== "" &&
              h.div
                .class("rounded-lg bg-canvas px-4 py-3 text-ink-muted")
                .children(
                  h.p.class("mb-1 font-medium").children("Original"),
                  h.pre.class(sample).children(original),
                ),
            h.div.class("grid gap-3 md:grid-cols-2").children(
              (["draft", "latest"] as const).map((side) => {
                const label = side === "draft" ? "Your draft" : `Version ${version}`;
                const text = change[side];

                const marks =
                  text.length + original.length < 8192
                    ? (markWords([original], [text]).added[0] ?? [])
                    : [];

                return h.label
                  .key(side)
                  .class(
                    "min-w-0 cursor-pointer space-y-2 rounded-lg border border-line p-4 hover:bg-surface-raised has-checked:border-accent has-checked:bg-accent-soft has-focus-visible:outline-2 has-focus-visible:outline-accent",
                  )
                  .children(
                    h.span.class("flex items-center gap-2 font-semibold").children(
                      h.input
                        .attrs({
                          type: "radio",
                          name: "keep-change",
                          "aria-label": label,
                          "aria-describedby": "change-" + side,
                        })
                        .class("size-4 accent-accent")
                        .disabled(saving || stale)
                        .checked(choices[index] === side)
                        .on("change", () => onChoose(index, side)),
                      label,
                    ),
                    text === ""
                      ? h.span
                          .attr("id", "change-" + side)
                          .class("block text-ink-muted")
                          .children("Remove this text")
                      : h.span
                          .attr("id", "change-" + side)
                          .class("block " + sample)
                          .children(...lineContent(h, { kind: "added", text, marks })),
                    change.draft &&
                      change.latest &&
                      ending(change.draft) !== ending(change.latest) &&
                      h.span
                        .class("block text-ink-muted")
                        .children(ending(text) ? "Ends with a line break" : "No final line break"),
                  );
              }),
            ),
          ),
        ),
      ),
    h.div
      .class("flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-line p-3")
      .children(
        position > 0 &&
          Button(h, { disabled: saving, onPress: onMove(position - 1) }).children("Previous"),
        Button(h, {
          tone: "primary",
          disabled: saving || locked || stale || !choices[index],
          onPress: last ? save : onMove(position + 1),
        }).children(saving ? "Saving…" : last ? "Save version" : "Next change"),
      ),
  );
}
