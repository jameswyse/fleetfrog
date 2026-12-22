import { assert, test } from "ubqtest";

import { nearMatch } from "./highlighted.ts";

test("a long lead-in is cut at a word so the match shows in a narrow row", () => {
  const snippet = "The lower field needs 32 m of lift, so the Diaphragm pump suits it best.";
  assert.equal(nearMatch(snippet, "diaphragm"), "…lift, so the Diaphragm pump suits it best.");
});

test("a snippet stays whole when the match is near its start or can't be found", () => {
  assert.equal(nearMatch("The Diaphragm pump", "diaphragm"), "The Diaphragm pump");

  const other = "The lower field needs 32 m of lift from the bore";
  assert.equal(nearMatch(other, "valve"), other);
});

test("an unbroken lead-in keeps only its end", () => {
  assert.equal(nearMatch("x".repeat(60) + "pump", "pump"), "…" + "x".repeat(16) + "pump");
});

test("a letter that grows in lower case doesn't hide the match", () => {
  const snippet = "İzmir's lower field needs 32 m of lift, so the Diaphragm pump suits it best.";
  assert.equal(nearMatch(snippet, "diaphragm"), "…lift, so the Diaphragm pump suits it best.");
});

test("punctuation in a search is matched as it is typed", () => {
  const snippet =
    "The lower field needs 32 m of lift, so read parts/1.csv (again) before ordering.";

  assert.equal(
    nearMatch(snippet, "1.csv (again)"),
    "…so read parts/1.csv (again) before ordering.",
  );

  assert.equal(nearMatch(snippet, "1+csv"), snippet);
});
