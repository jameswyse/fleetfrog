import { Effect, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { FilterBar } from "./FilterBar.ts";
import { choiceFilter, dateFilter } from "./pageFilters.ts";

const boats = ["Alder", "Birch", "Cedar", "Dune", "Elm", "Fern", "Gum", "Hazel", "Iris"];

const Message = UiSchema.TaggedEnum({
  ChoseBoats: { boats: Schema.Array(Schema.String) },
  Cleared: {},
});

const Page = Html.component({
  name: "Page",
  props: Schema.Struct({ boats: Schema.Array(Schema.String) }),
  model: Schema.Array(Schema.String),
  message: Message,
}).make({
  init: ({ props }) => props.boats,
  update: {
    ChoseBoats: ($, { boats: chosen }) => $.set(chosen),
    Cleared: ($) => $.set([]),
  },
  view: (h, chosen) =>
    FilterBar(h, {
      key: "filters",
      shown: true,
      status: { text: `${chosen.length} chosen`, hint: null, note: null, searching: false },
      filters: [
        choiceFilter({
          id: "machine",
          options: boats.map((value) => ({ value, label: value, count: 1 })),
          active: chosen,
          label: (value) => (boats.includes(value) ? value : "Unknown machine"),
          onChange: (next = []) => Message.ChoseBoats({ boats: next }),
        }),
        dateFilter({ id: "active", dates: {}, onChange: () => Message.Cleared() }),
      ],
      search: h.div,
      actions: [],
      onClear: Message.Cleared(),
    }),
});

const button = (name: string | RegExp) => HtmlLocator.role("button", { name });
const finder = HtmlLocator.role("searchbox", { name: "Find a machine" });
const status = HtmlLocator.role("status");

test(
  "a long list is searched from the row, and Enter chooses the first match",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(Page, { boats: [] });
      yield* play.click(button("Filters"));
      yield* play.expect(button("Machine")).toBeFocused();
      yield* play.click(button("Machine"));
      yield* play.expect(finder).toBeFocused();

      yield* play.keydown(finder, "Enter");
      yield* play.expectIgnored();
      yield* play.type(finder, "du");
      yield* play.expect(button(/^Alder/u)).toBeAbsent();
      yield* play.keydown(finder, "Enter");
      yield* play.expect(button(/^Dune/u)).toHaveAttribute("aria-pressed", "true");

      yield* play.type(finder, "nowhere");
      yield* play.expect(Locator.text("No matches.")).toExist();
      yield* play.keydown(finder, "Enter");
      yield* play.expectIgnored();
      yield* play.expect(button(/^Dune/u)).toHaveAttribute("aria-pressed", "true");

      yield* play.keydown(finder, "Escape");
      yield* play.expect(finder).toBeAbsent();
      yield* play.expect(button("Filters, 1 active")).toBeFocused();
      assert.equal(Locator.textOf(play.root.get(status)), "1 chosen");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a filter from a link that names nothing known can be removed on its own",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(Page, { boats: ["Gone", "Elm"] });
      yield* play.click(button("Remove filter: Unknown machine"));
      yield* play.expect(button("Remove filter: Unknown machine")).toBeAbsent();
      yield* play.expect(button("Remove filter: Elm")).toExist();
      yield* play.expect(button("Filters, 1 active")).toBeFocused();
      assert.equal(Locator.textOf(play.root.get(status)), "1 chosen");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a filter's name opens its choices, and going back returns to its place in the row",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(Page, { boats: ["Elm"] });
      yield* play.click(button("Elm, change machine filter"));
      yield* play.expect(finder).toBeFocused();
      yield* play.click(button("Machine, back to all filters"));
      yield* play.expect(button("Machine, 1 active")).toBeFocused();
      yield* play.click(button("Clear all"));
      yield* play.expect(button("Machine")).toBeAbsent();
      yield* play.expect(button("Filters")).toBeFocused();
      assert.equal(Locator.textOf(play.root.get(status)), "0 chosen");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
