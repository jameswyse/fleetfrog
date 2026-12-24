import { Redacted } from "effect";
import { HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { ToolInput } from "./ToolText.ts";

const open = (body: string, phrase = "") =>
  HtmlScene.start(ToolInput, { body, text: Redacted.make(phrase), match: null, wanted: false });

const marks = Locator.tag("mark");
const names = Locator.tag("dt");
const edit = JSON.stringify({ file: "pump.ts", old: 'lift("low");\nstop();' });

test("a tool's input is shown as named fields with its line breaks", () => {
  const scene = open(edit);

  assert.deepEqual(scene.all(names).map(Locator.textOf), ["file", "old"]);
  assert.equal(Locator.textOf(scene.get(Locator.tag("pre"))), 'lift("low");\nstop();');
});

test("input that isn't a set of fields is shown as it was recorded", () => {
  for (const body of ["rg -n pump", "[1,2]", "{}", '{"file":', '{"id":12345678901234567890}']) {
    assert.equal(Locator.textOf(open(body).root), body);
  }
});

test("a match that the fields would hide is shown in the recorded input", () => {
  assert.equal(open(edit, "low").all(marks).length, 1);

  const scene = open(edit, String.raw`(\"low\")`);
  assert.equal(scene.all(names).length, 0);
  assert.equal(scene.all(marks).length, 1);
});
