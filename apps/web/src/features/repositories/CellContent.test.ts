import { Schema } from "effect";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { repository } from "../actions/testActionTargets.ts";
import { CellContent } from "./CellContent.ts";
import { summariseCell, type CellSummary } from "./cellSummary.ts";

function render(cell: CellSummary, activity: string | null = null) {
  const Cell = Html.component({ name: "Cell", model: Schema.Null, message: Schema.Never }).make({
    init: () => null,
    update: () => null,
    view: (h) =>
      h.button(
        CellContent(h, {
          cell,
          align: "Center",
          activity: activity === null ? null : h.span(activity),
        }),
      ),
  });

  return HtmlScene.start(Cell, {});
}

test("a cell names its problem and sync directions and replaces holdings with active progress", () => {
  const summary = summariseCell(repository.checkouts);
  assert(summary);

  const cell = {
    ...summary,
    problem: "Conflicts",
    offDefault: true,
    changes: 2,
    ahead: 1,
    behind: 3,
    remoteMoved: true,
    stashes: 2,
  } as const;

  const scene = render(cell);
  assert(
    scene.query(
      HtmlLocator.role("button", {
        name: /not the default branch.*Merge conflicts.*2 changed files.*1 commit to push.*3 commits to pull.*2 stashes/,
      }),
    ),
  );
  assert.equal(scene.query(Locator.text("not fetched yet")), undefined);
  const active = render({ ...cell, behind: 0 }, "Fetching");
  assert(active.query(Locator.text("Fetching")));
  assert(active.query(Locator.text("not fetched yet")));
  assert.equal(active.query(Locator.text("2 stashes")), undefined);
});

test("only a clean checkout with no sync work shows the clean glyph", () => {
  const summary = summariseCell(repository.checkouts);
  assert(summary);
  const clean = { ...summary, problem: null, changes: 0, ahead: 0, behind: 0, remoteMoved: false };
  const glyph = Locator.text("Clean and up to date");
  assert(render(clean).query(glyph));
  assert.equal(render({ ...clean, branch: null, problem: "Unreadable" }).query(glyph), undefined);
});

test("the last reading for an unavailable checkout never looks clean", () => {
  const cell = summariseCell(
    repository.checkouts.map((entry) => ({
      ...entry,
      checkout: { ...entry.checkout, unavailable: true },
    })),
  );

  assert(cell);
  const scene = render(cell);
  assert(scene.query(HtmlLocator.role("button", { name: /Unavailable · Last read/ })));
  assert.equal(scene.query(Locator.text("Clean and up to date")), undefined);
});
