import { assert, test } from "ubqtest";

import { zipPaths } from "./zipNames.ts";

test("uses one ZIP directory for equivalent Library folder names", () => {
  const pathOf = zipPaths("Album");

  assert.deepEqual(
    [
      ["Photos", "b.jpg"],
      ["photos", "a.jpg"],
      ["photos.", "c.jpg"],
      ["Café", "b.jpg"],
      ["Cafe\u0301", "a.jpg"],
    ].map(pathOf),
    [
      "Album/Photos/b.jpg",
      "Album/Photos/a.jpg",
      "Album/photos 2/c.jpg",
      "Album/Café/b.jpg",
      "Album/Café/a.jpg",
    ],
  );
});

test("keeps the file extension when shortening multibyte ZIP names", () => {
  const pathOf = zipPaths("Album");
  const stem = "界".repeat(100);

  assert.equal(pathOf([`${stem}.jpg`]), `Album/${"界".repeat(78)}.jpg`);
  assert.equal(pathOf([`${stem}.png`]), `Album/${"界".repeat(78)}.png`);
});
