import { assert, test } from "ubqtest";

import { locations, placeId, toPlace } from "./browse/location.ts";
import { itemId } from "./testLibrary.ts";

test("moving a folder offers other branches and empty projects and excludes the whole subtree", () => {
  const folder = (id: number, parent: number | null, name: string) => ({
    id: itemId(id),
    parent: parent ? itemId(parent) : null,
    project: null,
    name,
    pinned: false,
    changedAt: "2026-01-03T00:00:00.000Z",
    description: null,
    files: 0,
    keepTogether: false,
    opensTo: null,
    archived: false,
  });

  const available = locations(
    [
      folder(1, null, "Store"),
      folder(2, 1, "Notes"),
      folder(3, 2, "Drafts"),
      folder(4, 1, "Reports"),
    ],
    [{ id: itemId(5), name: "Garden" }],
    itemId(2),
  );

  assert.deepEqual(
    available.map(({ name }) => name),
    ["Garden", "Store", "Store / Reports"],
  );
  assert.deepEqual(
    available.map(({ id }) => toPlace(id)),
    [{ project: itemId(5) }, { folder: itemId(1) }, { folder: itemId(4) }],
  );
  assert.equal(placeId(null), "");
});
