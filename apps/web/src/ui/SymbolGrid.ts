import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Server } from "lucide";

import { Icon } from "./Icon.ts";
import { iconNames, namedIcon } from "./iconLibrary.ts";

const shown = 48;

const SymbolEvents = UiSchema.TaggedEnum({ ChoseSymbol: { name: Schema.String } });

const Message = UiSchema.TaggedEnum({
  ChoseSymbol: { name: Schema.String },
  ConfirmedSearch: {},
  SearchedSymbols: { text: Schema.String },
});

export const SymbolGrid = Html.component({
  name: "SymbolGrid",
  props: Schema.Struct({
    selected: Schema.NullOr(Schema.String),
    suggestions: Schema.Array(Schema.String),
    disabled: Schema.Boolean,
  }),
  model: Schema.String,
  message: Message,
  events: SymbolEvents,
}).make({
  init: () => "",
  update: {
    ConfirmedSearch: ($) => $.model,
    SearchedSymbols: (_, { text }) => text,
    ChoseSymbol: ($, { name }) => $.emit(SymbolEvents.ChoseSymbol({ name })),
  },
  view: (h, filter) => {
    const { selected, suggestions, disabled } = h.props;
    const query = filter.trim().toLowerCase().replaceAll(" ", "-");

    const matches = query
      ? iconNames
          .filter((name) => name.includes(query))
          .toSorted((a, b) => Number(b === query) - Number(a === query))
      : suggestions;

    return h.div.class("flex min-h-0 flex-1 flex-col gap-3 short:gap-1").children(
      h.input
        .class(
          "mt-1 block min-h-9 w-full rounded-md border border-ink-muted bg-surface px-2.5 text-sm",
        )
        .attrs({ type: "search", placeholder: "Search Lucide icons", "aria-label": "Search icons" })
        .value(filter)
        .on(
          "keydown",
          ({ key, composing }) =>
            key === "Enter" && !composing ? Message.ConfirmedSearch() : undefined,
          { preventDefault: true },
        )
        .disabled(disabled)
        .on("input", ({ value }) => Message.SearchedSymbols({ text: value })),
      matches.length > 0 &&
        h.div
          .class(
            "grid auto-rows-max overflow-y-auto overscroll-contain grid-cols-[repeat(auto-fill,minmax(2.5rem,1fr))] gap-1 rounded-xl border border-line bg-surface p-2",
          )
          .children(
            matches.slice(0, shown).map((name) =>
              h.label
                .key(name)
                .class(
                  "relative grid min-h-10 cursor-pointer place-items-center rounded-md text-ink-muted hover:bg-canvas has-checked:bg-accent-soft has-checked:text-accent-text has-checked:ring-1 has-checked:ring-accent focus-within:outline-2",
                )
                .attr("title", name)
                .children(
                  h.input
                    .class("sr-only")
                    .attrs({ type: "radio", name: "icon", "aria-label": name })
                    .checked(selected === name)
                    .disabled(disabled)
                    .on("change", () => Message.ChoseSymbol({ name })),
                  Icon(h, namedIcon(name) ?? Server, "size-5"),
                ),
            ),
          ),
      h.p
        .attr("role", "status")
        .class("text-xs text-ink-muted empty:sr-only")
        .children(
          !matches.length && "No icons match. Try a shorter word.",
          query &&
            matches.length > shown &&
            `Showing the first ${shown} results. Refine your search for more.`,
        ),
    );
  },
});
