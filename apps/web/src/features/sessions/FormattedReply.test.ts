import { Redacted } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { FormattedReply } from "./FormattedReply.ts";

import type { FoundText } from "./sessionQueries.ts";

const open = (body: string, phrase = "", match: FoundText | null = null) =>
  HtmlScene.start(FormattedReply, {
    body,
    text: Redacted.make(phrase),
    match,
    wanted: false,
  });

const links = HtmlLocator.role("link");
const marks = Locator.tag("mark");
const paths = Locator.tag("details");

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
  assert.equal(scene.all(links).length, 0);
  assert(Locator.textOf(scene.root).includes("Image: Lid render"));
  assert(Locator.textOf(scene.root).includes("<img src=x onerror=alert(1)>"));
});

test("a link to a file on the machine opens to show its path without leading anywhere", () => {
  const scene = open("See [lid.scad](/srv/lamp/lid.scad:12).");

  assert.equal(scene.all(links).length, 0);
  assert.equal(Locator.textOf(scene.get(Locator.tag("summary"))), "lid.scad");
  assert(Locator.textOf(scene.get(paths)).includes("/srv/lamp/lid.scad:12"));
  assert.equal(scene.get(paths).attrs?.open, undefined);
});

test("a search marks its matches in text, code and code blocks", () => {
  const scene = open("The pump.\n\nRun `pump --lift`.\n\n```\norder pump\n```", "pump");

  assert.equal(scene.all(marks).length, 3);
});

test("a build badge leads to the page it links", () => {
  const scene = open("[![Build](https://example.com/badge.svg)](https://example.com/builds/1)");

  assert.deepEqual(
    scene.all(links).map((link) => [link.attrs?.href, Locator.textOf(link)]),
    [["https://example.com/builds/1", "Image: Build (https://example.com/badge.svg)"]],
  );
});

test("a search shows a match that is only in the address behind a link or image", () => {
  const scene = open(
    "[app.ts](/srv/pump/app.ts:12), [guide](https://example.com/pump), ![Lid](https://example.com/pump.png)",
    "pump",
  );

  assert.equal(scene.all(marks).length, 3);
});

test("a search shows an address that matches even when the link's own text does", () => {
  const scene = open(
    "[`pump.ts`](/srv/pump.ts:12) and the [pump](https://example.com/pump)",
    "pump",
  );

  assert.equal(scene.all(marks).length, 4);
  assert.equal(scene.get(paths).attrs?.open, "");
});

for (const [name, body, phrase, expected] of [
  ["a bare address once", "See <https://example.com/pump>, then the pump.", "pump", 2],
  ["a code block's language", '```json\n{ "json": 1 }\n```\n\nThat json.', "json", 3],
  ["a link's title", '[Lift](https://example.com "pump") and a pump', "pump", 2],
  ["an escaped character", "Salt &amp; an amp", "amp", 2],
  ["a phrase that starts inside bold text", "A **loud** pump and **loud** pumps", "loud** pump", 2],
  ["a dotted capital", "İzmir and izmir", "izmir", 2],
  ["a decoded character", "Salt &amp; then &#97;mp and an amp", "amp", 2],
] as const) {
  test(`a search marks every place the recorded text matches: ${name}`, () => {
    assert.equal(open(body, phrase).all(marks).length, expected);
  });
}

test("a search shows character codes as recorded, so a decoded one can't pass for a match", () => {
  const body = "Salt &amp; pepper\n\n&#97;mp\n\namp";

  assert.equal(Locator.textOf(open(body, "amp").root), body);
  assert.equal(Locator.textOf(open(body, "tank").root).includes("&"), true);
  assert.equal(Locator.textOf(open(body, "tank").root).includes("&#97;"), false);
});

for (const [name, body, wanted, expected] of [
  ["a phrase", "Run npm install before the build.", "npm install", ["npm install"]],
  ["a phrase found again in bold", "Fit a pump. The **pump** lifts.", "pump", ["pump", "pump"]],
  ["part of a path", "Open end_50%/pump.ts, then lift.", "_50%/pu", ["_50%/pu"]],
  ["text after an emoji", "Lift 🐸🐸 the pump.", "the pump", ["the pump"]],
  ["a closing code fence", "```\nlift()\n```\n\nAfter.", "```\n\nAfter", ["```\n\nAfter"]],
] as const) {
  test(`a link to a match in a reply marks all of it without a search: ${name}`, () => {
    const offset = Array.from(body.split(wanted, 1).join("")).length;
    const scene = open(body, "", { offset, length: Array.from(wanted).length });
    assert.deepEqual(scene.all(marks).map(Locator.textOf), [...expected]);
  });
}

test("a search marks a match in an image's caption", () => {
  const scene = open("![Pump](https://example.com/lid.png)", "pump");

  assert.equal(scene.all(marks).length, 1);
});

test("directives an agent writes for its own app stay readable", () => {
  const scene = open('Done.\n\n::git-commit{cwd="/srv/lamp"}');

  assert(Locator.textOf(scene.root).includes("::git-commit"));
});

test("a reply can hold several code blocks", () => {
  const scene = open("```ts\nlift();\n```\n\nthen\n\n```ts\ndrain();\n```");

  assert.equal(scene.all(Locator.tag("pre")).length, 2);
});
