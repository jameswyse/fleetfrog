import { assert, test } from "ubqtest";

import { orchard, workshop } from "../sessions/testSessions.ts";
import { dragsAs, dropPlace, droppedAt, type ItemPlace } from "./libraryDrag.ts";
import { itemId } from "./testLibrary.ts";

const plan = { item: itemId(1), title: "Plan", project: orchard, folder: "Pumps" };

function drop(place: ItemPlace, dragged = plan) {
  const { "data-sortable-list": list } = dropPlace(place, null);
  const move = droppedAt(dragsAs(dragged), list);

  return move && { project: move.project, folder: move.folder };
}

test("an item dropped on another project leaves its folder behind", () => {
  assert.deepEqual(drop({ shownIn: "panel", project: workshop }), {
    project: workshop,
    folder: null,
  });
  assert.deepEqual(drop({ shownIn: "list", project: null }), { project: null, folder: null });
});

test("an item dropped on a folder joins it, and keeps its project unless the folder is in another", () => {
  assert.deepEqual(drop({ shownIn: "list", folder: "Lids" }), {
    project: orchard,
    folder: "Lids",
  });
  assert.deepEqual(drop({ shownIn: "list", folder: null }), { project: orchard, folder: null });
  assert.deepEqual(drop({ shownIn: "list", project: workshop, folder: "Pumps" }), {
    project: workshop,
    folder: "Pumps",
  });
});

test("an item dropped where it already is stays in its folder", () => {
  assert.equal(drop({ shownIn: "panel", project: orchard }), null);
  assert.equal(drop({ shownIn: "list", project: orchard, folder: "Pumps" }), null);
  assert.equal(drop({ shownIn: "list", folder: "Pumps" }), null);
});
