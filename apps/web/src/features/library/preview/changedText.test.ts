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
  assert.deepEqual(changed("ok\nfirst\nok\nsecond\n", "new\nok\nfirst\nok\nsecond\nlast\n"), [
    "new\n",
    "last\n",
  ]);
  assert.deepEqual(changed("one\ntwo\n", "zero\none\ntwo\nthree\n"), ["zero\n", "three\n"]);
});

test("lines that repeat are paired by what surrounds them, not by their order", () => {
  const reading = (value: number) => `  {\n    "reading": ${value}\n  },\n`;
  const readings = (values: ReadonlyArray<number>) => values.map(reading).join("");
  const kept = Array.from({ length: 20 }, (_, index) => index + 100);
  const before = readings([...kept, 1, 2, 3]);
  const after = readings([50, 51, ...kept, 60]);

  assert.deepEqual(changed(before, after).join("").match(/\d+/gu), ["50", "51", "60"]);
});

test("a record added between two others leaves the lines they share with it alone", () => {
  const record = (name: string) => `# ${name}\nStatus: pending\n`;

  assert.deepEqual(
    changed(
      ["Alpha", "Bravo", "Carol"].map(record).join(""),
      ["Alpha", "New", "Bravo", "Carol"].map(record).join(""),
    ),
    ["# New\nStatus: pending\n"],
  );
});
