import { Effect, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { machine } from "../../fleet/testFleet.ts";
import { FilterBar } from "./FilterBar.ts";
import { choiceFilter, dateFilter } from "./pageFilters.ts";

const boats = ["Alder", "Birch", "Cedar", "Dune", "Elm", "Fern", "Gum", "Hazel", "Iris"];

const Message = UiSchema.TaggedEnum({
  ChoseBoats: { boats: Schema.Array(Schema.String) },
  Cleared: {},
});

const Page = Html.component({
  name: "Page",
  props: Schema.Struct({
    boats: Schema.Array(Schema.String),
    dated: Schema.Boolean,
    onlyWhileChosen: Schema.optionalKey(Schema.Boolean),
    besidePeriod: Schema.optionalKey(Schema.Boolean),
  }),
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
          picture: (value) =>
            value === "Dune"
              ? { ...machine, customIcon: { _tag: "Device", name: "mac-mini" } }
              : undefined,
          options:
            h.props.onlyWhileChosen && chosen.length === 0
              ? []
              : boats
                  .slice(0, h.props.besidePeriod ? 3 : boats.length)
                  .map((value) => ({ value, label: value, count: 1 })),
          active: chosen,
          label: (value) => (boats.includes(value) ? value : "Unknown machine"),
          onChange: (next = []) => Message.ChoseBoats({ boats: next }),
        }),
        h.props.dated &&
          dateFilter({
            id: "active",
            periods: ["today", "week"],
            dates: {},
            onChange: () => Message.Cleared(),
          }),
      ],
      ...(h.props.besidePeriod && {
        period: dateFilter({
          id: "period",
          periods: ["today", "week"],
          dates: { period: "week" },
          onChange: () => Message.Cleared(),
        }),
      }),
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
      const play = yield* HtmlPlay.make(Page, { boats: [], dated: true });
      yield* play.click(button("Filters"));
      yield* play.expect(button("Machine")).toBeFocused();
      yield* play.click(button("Machine"));
      yield* play.expect(finder).toBeFocused();

      const picture = Locator.attr("src", "/icons/devices/mac-mini.svg");

      yield* play.expect(picture).toExist();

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
      yield* play.expect(Locator.inside(button("Dune, change machine filter"), picture)).toExist();
      yield* play.expect(button("Filters, 1 active")).toBeFocused();
      assert.equal(Locator.textOf(play.root.get(status)), "1 chosen");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a filter from a link that names nothing known can be removed on its own",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(Page, { boats: ["Gone", "Elm"], dated: true });
      yield* play.click(button("Remove filter: Unknown machine, machine"));
      yield* play.expect(button("Remove filter: Unknown machine, machine")).toBeAbsent();
      yield* play.expect(button("Remove filter: Elm, machine")).toExist();
      yield* play.expect(button("Filters, 1 active")).toBeFocused();
      assert.equal(Locator.textOf(play.root.get(status)), "1 chosen");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a filter's name opens its choices, and going back returns to its place in the row",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(Page, { boats: ["Elm"], dated: true });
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

test(
  "a filter that goes away while its choices are open leaves the others in the row",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(Page, {
        boats: ["Elm"],
        dated: true,
        onlyWhileChosen: true,
      });

      yield* play.click(button("Elm, change machine filter"));
      yield* play.click(button(/^Elm/u));
      yield* play.expect(finder).toBeAbsent();
      yield* play.expect(button("Active")).toBeFocused();
      assert.equal(Locator.textOf(play.root.get(status)), "0 chosen");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a page with a single filter opens straight on its choices, with no step back",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(Page, { boats: ["Elm"], dated: false });
      yield* play.click(button("Filters, 1 active"));
      yield* play.expect(finder).toBeFocused();
      yield* play.expect(button("Machine, back to all filters")).toBeAbsent();
      yield* play.click(button("Done"));
      yield* play.expect(button("Filters, 1 active")).toBeFocused();
      assert(play.root.query(button("Remove filter: Elm, machine")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "opening a short list moves to its first choice, not to the period beside it",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(Page, { boats: ["Elm"], dated: false, besidePeriod: true });
      yield* play.click(button("Elm, change machine filter"));
      yield* play.expect(button(/^Alder/u)).toBeFocused();
      assert(play.root.query(button("Today")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
