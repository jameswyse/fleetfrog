import { Redacted } from "effect";
import { HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { FormattedPrompt } from "./FormattedPrompt.ts";

import type { FoundText } from "../sessionQueries.ts";

const open = (body: string, { phrase = "", match }: { phrase?: string; match?: FoundText } = {}) =>
  HtmlScene.start(FormattedPrompt, {
    body,
    text: Redacted.make(phrase),
    match: match ?? null,
    cut: false,
    place: "prompt",
    wanted: false,
  });

const marks = Locator.tag("mark");
const blocks = Locator.tag("details");

const rules = Array.from({ length: 20 }, (_, index) => `Rule ${index + 1}: tend the pond.`);
const reminder = `<system-reminder>\n${rules.join("\n")}\n</system-reminder>\n\nDrain the pond.`;

const review =
  "<command-message>review</command-message>\n<command-name>/review</command-name>\n<command-args>the pump change</command-args>";

test("a long block a program added stays closed until a search finds something in it", () => {
  assert.equal(open(reminder).get(blocks).attrs?.open, undefined);
  assert.equal(open(reminder, { phrase: "drain" }).get(blocks).attrs?.open, undefined);

  const found = open(reminder, { phrase: "rule 17" });
  assert.equal(found.get(blocks).attrs?.open, "");
  assert.equal(Locator.textOf(found.get(marks)), "Rule 17");
});

test("a link to one place in a prompt opens the block around it", () => {
  const scene = open(reminder, {
    match: { offset: reminder.indexOf("Rule 17"), length: "Rule 17".length },
  });

  assert.equal(scene.get(blocks).attrs?.open, "");
  assert.equal(scene.all(marks).length, 1);
});

test("a match that runs from the person's words into code is marked in both", () => {
  const scene = open("Run `pump --lift` now.", { phrase: "run `pump" });

  assert.deepEqual(scene.all(marks).map(Locator.textOf), ["Run ", "pump"]);
});

test("a slash command reads as the line someone typed", () => {
  assert.equal(Locator.textOf(open(review).root), "/review the pump change");
});

test("a search still finds the tags a slash command leaves out", () => {
  assert.notEqual(open(review, { phrase: "command-message" }).all(marks).length, 0);
});

test("a search shows both places a slash command's name is recorded", () => {
  const scene = open(review, { phrase: "review" });

  assert.equal(scene.all(marks).length, 2);
  assert(!Locator.textOf(scene.root).includes("<command-name>"));
});

test("a search for a word in a closing tag shows the recorded prompt", () => {
  const scene = open("<rule>Fit the rule</rule>", { phrase: "rule" });

  assert.equal(scene.all(marks).length, 3);
});

test("each part of a match says which match it belongs to, whatever holds it", () => {
  const matchesShown = (body: string, phrase: string) =>
    open(body, { phrase })
      .all(marks)
      .map(({ attrs }) => attrs?.["data-match"]);

  assert.deepEqual(matchesShown("# Check\n\n# Check", "# Check"), ["0", "0", "1", "1"]);
  assert.deepEqual(matchesShown("<rule>\nFit\nit\n</rule>", "rule>"), ["0", "1"]);
});

test("a prompt can hold several code blocks", () => {
  const scene = open("```ts\nlift();\n```\n\nthen\n\n```ts\ndrain();\n```");

  assert.equal(scene.all(Locator.tag("pre")).length, 2);
});

test("a block that is still loading starts closed", () => {
  const scene = HtmlScene.start(FormattedPrompt, {
    body: "<pond-notes>\nThe pond is full.\nThe pump is off.",
    text: Redacted.make(""),
    match: null,
    cut: true,
    place: "prompt",
    wanted: false,
  });

  assert.equal(scene.get(blocks).attrs?.open, undefined);
});

test("a prompt can't load an image or run markup", () => {
  const written = '<img src="https://example.com/lid.png" onerror="alert(1)">';
  const scene = open(`Why does ${written} fail?`);

  assert.equal(scene.all(Locator.tag("img")).length, 0);
  assert.equal(Locator.textOf(scene.root), `Why does ${written} fail?`);
});
