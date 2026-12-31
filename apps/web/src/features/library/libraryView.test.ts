import { DateTime } from "effect";
import { assert, test } from "ubqtest";

import { libraryFilter } from "./libraryView.ts";

const day = { today: "2026-09-10", zone: DateTime.zoneMakeNamedUnsafe("Australia/Brisbane") };

test("galleries filter as images", () => {
  assert.deepEqual(libraryFilter({ type: "images" }, day).kinds?.toSorted(), ["gallery", "image"]);
});
test("saved days become times in the viewer's time zone", () => {
  assert.deepEqual(libraryFilter({ from: "2026-09-01", to: "2026-09-02" }, day), {
    from: "2026-08-31T14:00:00.000Z",
    to: "2026-09-02T14:00:00.000Z",
  });
});
