import { assert, test } from "ubqtest";

import { changedText } from "./changedText.ts";

const changed = (before: string, after: string) => {
  const { from, to } = changedText(before, after);

  return after.slice(from, to);
};

test("the lines that changed are found, whole, between those that didn't", () => {
  assert.equal(changed("one\ntwo\nthree\n", "one\n2 two\nthree\n"), "2 two\n");
  assert.equal(changed("one\nthree\n", "one\ntwo\nthree\n"), "two\n");
  assert.equal(changed("one", "one\ntwo"), "one\ntwo");
  assert.equal(changed("", "one\ntwo"), "one\ntwo");
  assert.equal(changed("one\ntwo\n", "one\n"), "");
  assert.equal(changed("same", "same"), "");
});
