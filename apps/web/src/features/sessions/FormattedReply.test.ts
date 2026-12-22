import { Redacted } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { FormattedReply } from "./FormattedReply.ts";

const open = (body: string, phrase = "") =>
  HtmlScene.start(FormattedReply, { body, text: Redacted.make(phrase), wanted: false });

const links = HtmlLocator.role("link");
const marks = Locator.tag("mark");

test("headings in a reply sit below the reader's own headings", () => {
  const scene = open("# Pumps\n\n## Lift\n\nThe **diaphragm** pump.");

  const headings = scene.all(HtmlLocator.role("heading"));
  assert.deepEqual(
    headings.map((heading) => [heading.tag, Locator.textOf(heading)]),
    [
      ["h4", "Pumps"],
      ["h5", "Lift"],
    ],
  );
});

test("a session can't load an image or run markup", () => {
  const scene = open(
    "![Lid render](https://example.com/lid.png)\n\n<img src=x onerror=alert(1)>\n\n[open](javascript:alert(1))",
  );

  assert.equal(scene.all(Locator.tag("img")).length, 0);
  assert.deepEqual(
    scene.all(links).map(({ attrs }) => attrs?.href),
    ["https://example.com/lid.png"],
  );
  assert(Locator.textOf(scene.root).includes("<img src=x onerror=alert(1)>"));
});

test("a link to a file on the machine keeps its path without leading anywhere", () => {
  const scene = open("See [lid.scad](/srv/lamp/lid.scad:12).");

  assert.equal(scene.all(links).length, 0);
  assert.equal(
    Locator.textOf(scene.get(Locator.attr("title", "/srv/lamp/lid.scad:12"))),
    "lid.scad",
  );
});

test("a search marks its matches in text, code and code blocks", () => {
  const scene = open("The pump.\n\nRun `pump --lift`.\n\n```\norder pump\n```", "pump");

  assert.equal(scene.all(marks).length, 3);
});

test("directives an agent writes for its own app stay readable", () => {
  const scene = open('Done.\n\n::git-commit{cwd="/srv/lamp"}');

  assert(Locator.textOf(scene.root).includes("::git-commit"));
});
