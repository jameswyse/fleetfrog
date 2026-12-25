import { assert, test } from "ubqtest";

import { compareText } from "./compareText.ts";

const drawn = (before: string, after: string) =>
  compareText(before, after).map((line) => {
    if (line.kind === "skipped") {
      return `… ${line.count}`;
    }

    const { kind, text, marks } = line;

    const marked = marks
      .toReversed()
      .reduce(
        (shown, { from, to }) =>
          `${shown.slice(0, from)}[${shown.slice(from, to)}]${shown.slice(to)}`,
        text,
      );

    return `${{ same: " ", removed: "-", added: "+" }[kind]}${marked}`;
  });

const numbered = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, index) => `Step ${from + index}`);

test("a changed line marks only its changed words", () => {
  assert.deepEqual(
    drawn(
      "# Pump\nFill the casing with clean water first.\nEnd",
      "# Pump\nFill the casing with cold tank water first.\nEnd",
    ),
    [
      " # Pump",
      "-Fill the casing with [clean] water first.",
      "+Fill the casing with [cold tank] water first.",
      " End",
    ],
  );
});

test("a paragraph wrapped differently marks nothing it kept", () => {
  assert.deepEqual(
    drawn("Fill the casing with\nwater first.", "Fill the casing\nwith water first."),
    ["-Fill the casing with", "-water first.", "+Fill the casing", "+with water first."],
  );
});

test("a rewritten line has no marked words", () => {
  assert.deepEqual(drawn("Fill the casing.", "Order nine new valves today."), [
    "-Fill the casing.",
    "+Order nine new valves today.",
  ]);
});

test("unchanged lines away from a change fold together", () => {
  const steps = numbered(1, 20);

  assert.deepEqual(drawn(steps.join("\n"), steps.with(9, "Rest").join("\n")), [
    "… 6",
    " Step 7",
    " Step 8",
    " Step 9",
    "-Step 10",
    "+Rest",
    " Step 11",
    " Step 12",
    " Step 13",
    "… 7",
  ]);
});

test("new line endings and a missing last line break aren't changes", () => {
  assert.deepEqual(drawn("One\r\nTwo\r\n", "One\nTwo"), []);
});

test("an empty file gains every line", () => {
  assert.deepEqual(drawn("", "One\n\nTwo\n"), ["+One", "+", "+Two"]);
});

test("a very long document changed at both ends keeps its middle", () => {
  const lines = Array.from({ length: 9_000 }, (_, index) => `Reading ${index} was steady`);
  const later = lines.with(0, "A new start").with(8_999, "A new end");

  assert.deepEqual(drawn(lines.join("\n"), later.join("\n")), [
    "-Reading 0 was steady",
    "+A new start",
    " Reading 1 was steady",
    " Reading 2 was steady",
    " Reading 3 was steady",
    "… 8992",
    " Reading 8996 was steady",
    " Reading 8997 was steady",
    " Reading 8998 was steady",
    "-Reading 8999 was steady",
    "+A new end",
  ]);
});

test("a line added above a long repetitive log leaves the rest unchanged", () => {
  const rows = Array.from({ length: 5_000 }, (_, index) => (index % 2 === 0 ? "0,0" : "1,1"));
  const before = ["time,level", ...rows, "end"];
  const after = ["time,depth", "new", ...rows, "stopped"];
  const lines = compareText(before.join("\n"), after.join("\n"));

  assert.deepEqual(
    lines.flatMap((line) => (line.kind === "removed" || line.kind === "added" ? [line.text] : [])),
    ["time,level", "time,depth", "new", "end", "stopped"],
  );
});

test("a log with many new readings keeps its long steady stretch", () => {
  const steady = Array.from({ length: 6_000 }, () => "ok");
  const readings = (word: string) => Array.from({ length: 520 }, (_, index) => `${word} ${index}`);
  const before = ["cold", ...steady, ...readings("low")];
  const after = ["warm", ...steady, ...readings("high")];
  const lines = compareText(before.join("\n"), after.join("\n"));

  assert.equal(lines.filter(({ kind }) => kind === "removed").length, 521);
  assert.equal(lines.filter(({ kind }) => kind === "added").length, 521);
});
