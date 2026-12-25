import { assert, test } from "ubqtest";

import { changedText } from "./changedText.ts";

const changed = (before: string, after: string) =>
  changedText(before, after).map(({ from, to }) => after.slice(from, to));

test("the lines that changed are found, whole, between those that didn't", () => {
  assert.deepEqual(changed("one\ntwo\nthree\n", "one\n2 two\nthree\n"), ["2 two\n"]);
  assert.deepEqual(changed("one\nthree\n", "one\ntwo\nthree\n"), ["two\n"]);
  assert.deepEqual(changed("one", "one\ntwo"), ["one\ntwo"]);
  assert.deepEqual(changed("", "one\ntwo"), ["one\ntwo"]);
  assert.deepEqual(changed("one\ntwo\n", "one\n"), []);
  assert.deepEqual(changed("same", "same"), []);
  assert.deepEqual(changed("one\ntwo\n", "zero\none\ntwo\nthree\n"), ["zero\n", "three\n"]);
});
