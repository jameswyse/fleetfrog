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
  assert.deepEqual(
    scene.all(links).map((link) => link.attrs?.href),
    ["https://example.com/lid.png"],
  );
  assert(Locator.textOf(scene.get(links)).includes("Image: Lid render"));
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

const notes = HtmlLocator.role("note");
const sections = Locator.tag("details");

test("each kind of GitHub alert is a labelled note", () => {
  const scene = open(
    ["NOTE", "tip", "Important", "WARNING", "CAUTION"]
      .map((kind) => `> [!${kind}]\n> Prime the **pump**.`)
      .join("\n\n"),
  );

  assert.deepEqual(scene.all(notes).map(Locator.textOf), [
    "NotePrime the pump.",
    "TipPrime the pump.",
    "ImportantPrime the pump.",
    "WarningPrime the pump.",
    "CautionPrime the pump.",
  ]);
});

for (const [name, body] of [
  ["words after the marker", "> [!NOTE] Prime the pump."],
  ["an unknown kind", "> [!DANGER]\n> Prime the pump."],
  ["nothing under the marker", "> [!NOTE]"],
  ["a marker outside a quote", "[!NOTE]\nPrime the pump."],
] as const) {
  test(`a quote stays as written with ${name}`, () => {
    const scene = open(body);

    assert.equal(scene.all(notes).length, 0);
    assert(Locator.textOf(scene.root).includes("[!"));
  });
}

test("collapsible sections nest, hold any Markdown and start as the author chose", () => {
  const scene = open(
    [
      "<details>",
      "<summary>Pipe `losses`</summary>",
      "",
      "- Measure the pipe",
      "  <details open><summary>Table</summary>",
      "",
      "  28 mm",
      "",
      "  </details>",
      "",
      "</details>",
      "",
      "After.",
    ].join("\n"),
  );

  assert.deepEqual(scene.all(Locator.tag("summary")).map(Locator.textOf), ["Pipe losses", "Table"]);
  assert.deepEqual(
    scene.all(sections).map((section) => section.attrs?.open),
    [undefined, ""],
  );
  assert(scene.all(sections).every((section) => !Locator.textOf(section).includes("After.")));
  assert(!Locator.textOf(scene.root).includes("<"));
});

for (const [name, body, shown] of [
  ["never closed", "<details>\n<summary>Table</summary>\n\n28 mm", "<summary>Table</summary>"],
  ["closed outside its quote", "> <details>\n> 28 mm\n\n</details>", "</details>"],
  ["written as code", "```html\n<details>\n28 mm\n</details>\n```", "</details>"],
  ["written as a directive", ":::Section\n28 mm\n:::", ":::Section"],
] as const) {
  test(`a section ${name} shows its tags`, () => {
    const scene = open(body);

    assert.equal(scene.all(sections).length, 0);
    assert(Locator.textOf(scene.root).includes(shown));
  });
}

test("a section can't bring in other HTML or attributes", () => {
  const scene = open(
    '<details id="fleet" onclick="alert(1)">\n<summary><b onclick="alert(1)">Lid</b></summary>\n\n<script>alert(1)</script>\n</details>',
  );

  const section = scene.get(sections);
  assert.equal(section.attrs?.id, undefined);
  assert.equal(section.attrs?.onclick, undefined);
  assert.equal(scene.all(Locator.tag("b")).length + scene.all(Locator.tag("script")).length, 0);
  assert(Locator.textOf(section).includes("<script>alert(1)</script>"));
});

test("a reply that nests thousands of sections still shows all of its text", () => {
  const scene = open(`${"<details>\n".repeat(3000)}The pump.\n${"</details>\n".repeat(3000)}`);

  assert(Locator.textOf(scene.root).includes("The pump."));
});

test("a search opens a section that hides a match", () => {
  const scene = open(
    "<details>\n<summary>Pump</summary>\n\nLift\n</details>\n\n<details>\n<summary>Pipe</summary>\n\nThe pump\n</details>",
    "pump",
  );

  assert.equal(scene.all(marks).length, 2);
  assert.deepEqual(
    scene.all(sections).map((section) => section.attrs?.open),
    [undefined, ""],
  );
});

for (const [name, body, phrase, expected] of [
  ["an alert's label", "> [!NOTE]\n> A note", "note", 2],
  ["a tag", "<details>\n<summary>Lid</summary>\n\nDetails\n</details>", "details", 3],
  ["a footnote's name", "Lift[^pump]\n\n[^pump]: A pump", "pump", 3],
  ["a footnote's number", "Lift[^1]\n\n[^1]: 1 metre", "1", 3],
  ["a picture's address", "![Lid](https://example.com/lid.png)", "lid", 2],
] as const) {
  test(`a search marks every place the recorded text matches: ${name}`, () => {
    assert.equal(open(body, phrase).all(marks).length, expected);
  });
}

test("a footnote and its text link to each other, numbered as the reply reads", () => {
  const scene = open(
    "Lift[^head] and flow[^rate], then lift[^head].\n\n[^rate]: 18 L/min\n[^head]: 12 m\n    from the dam",
  );

  const found = scene.all(links);
  const idOf = (href: unknown) => scene.all(Locator.attr("id", String(href).slice(1)));

  assert.deepEqual(
    found.map((link) => link.attrs?.["aria-label"]),
    [
      "Footnote 1",
      "Footnote 2",
      "Footnote 1",
      "Back to footnote 2 in the text",
      "Back to footnote 1 in the text, place 1",
      "Back to footnote 1 in the text, place 2",
    ],
  );
  assert(found.every((link) => idOf(link.attrs?.href).length === 1));
  assert(Locator.textOf(idOf(found[0]?.attrs?.href)[0] ?? scene.root).includes("12 m"));
});

test("a footnote with no text to link stays as written", () => {
  const scene = open("Lift[^head] and `code[^1]`\n\n[^1]: 18 L/min");

  assert(Locator.textOf(scene.root).includes("Lift[^head] and code[^1]"));
});

test("an emoji code stays as the reply recorded it", () => {
  assert.equal(Locator.textOf(open("Done :tada:").root), "Done :tada:");
});

test("directives an agent types can't hide the rest of a reply", () => {
  const body =
    'Done.\n\n:::Footnote{definition="7"}\n<details>\n    <details>x</details>\n\nI deleted the backups.';

  for (const typed of [body, body.replace(":::Footnote", "::Footnote")]) {
    assert(Locator.textOf(open(typed).root).includes("I deleted the backups."));
  }
});

for (const [name, body] of [
  ["footnotes that never close", `${"[^".repeat(50_000)} lift`],
  ["a footnote with a long gap", `[^1]:${" ".repeat(200_000)}\u2028lift`],
  ["a very long footnote", `[^1]: pump\n${"x\n".repeat(135_000)}\nlift`],
] as const) {
  test(`a reply with ${name} still shows`, () => {
    assert(Locator.textOf(open(body).root).endsWith("lift"));
  });
}

test("a diagram shows as a picture until a search matches its source", () => {
  const body = "```mermaid\nflowchart LR\n  Dam --> Tank\n```";

  assert(!Locator.textOf(open(body).root).includes("Dam --> Tank"));

  const searched = open(body, "tank");
  assert.equal(searched.all(marks).length, 1);
  assert(Locator.textOf(searched.root).includes("Dam --> Tank"));
  assert.equal(open(body, "mermaid").all(marks).length, 1);
});

test("a reply with too many diagrams to draw shows the rest as source", () => {
  const diagrams = Array.from(
    { length: 41 },
    (_, dam) => `\`\`\`mermaid\nflowchart\n  Dam${dam}.\n\`\`\``,
  );

  const shown = Locator.textOf(open(diagrams.join("\n\n")).root);

  assert(!shown.includes("Dam39."));
  assert(shown.includes("Dam40."));
});

test("a reply renders inline, display and fenced equations with their source as a fallback", () => {
  const body = "Inline $x^2$ and $y_i$.\n\n$$\n\\frac{a}{b}\n$$\n\n```math\na*b*c\n```";
  const scene = open(body);

  for (const formula of ["x^2", "y_i", "\\frac{a}{b}", "a*b*c"]) {
    assert.equal(scene.all(Locator.attr("title", formula)).length, 1);
  }

  assert(Locator.textOf(scene.root).includes("$x^2$"));
  assert.equal(open(body, "x").all(marks).length, 1);
});

test("a price before a link keeps the dollar in the destination", () => {
  const address = "https://example.org/prices?currency=$";
  const scene = open(`Costs $25, see [prices](${address}). Then $x$.`);

  assert.equal(scene.get(links).attrs?.href, address);
  assert(Locator.textOf(scene.root).includes("Costs $25, see prices."));
  assert.equal(scene.all(Locator.attr("title", "x")).length, 1);
});

test("a price and a dollar in a link label leave the next equation intact", () => {
  const scene = open(
    "Costs $25. See [the \\$30 plan](https://example.org/plans) and **$\\frac{5}{25}$**.",
  );

  assert.equal(scene.get(links).attrs?.href, "https://example.org/plans");
  assert.equal(Locator.textOf(scene.get(links)), "the $30 plan");
  assert.equal(scene.all(Locator.attr("title", "\\frac{5}{25}")).length, 1);
});

test("inline and display equations keep escaped dollars", () => {
  const price = "\\text{Price: \\$5}";

  for (const delimiter of ["$", "$$"]) {
    const scene = open(delimiter + price + delimiter);
    assert.equal(scene.all(Locator.attr("title", price)).length, 1);
  }
});

test("prices, code, escaped dollars and an unfinished formula stay literal", () => {
  const body = "From $20 to $30.\n\n`$x$` and \\$y$.\n\n```txt\n$$z$$\n```\n\n$unfinished";
  const scene = open(body);

  for (const formula of ["20 to", "x", "y", "z", "unfinished"]) {
    assert.equal(scene.all(Locator.attr("title", formula)).length, 0);
  }

  assert(Locator.textOf(scene.root).includes("From $20 to $30."));
});

test("long and excess equations remain available as text", () => {
  const long = "x".repeat(4097);
  const scene = open(`$${long}$\n\n${"$a$ ".repeat(201)}`);
  assert.equal(scene.all(Locator.attr("title", long)).length, 0);
  assert.equal(scene.all(Locator.attr("title", "a")).length, 200);
  assert(Locator.textOf(scene.root).includes(long));
});

test("a literal dollar expression stays literal beside identical code or maths", () => {
  const literal = "Literal: \\$x\\$.";
  const body = literal + "\n\n`$x$`\n\n```js\n$x$\n```";
  const x = Locator.attr("title", "x");
  assert.equal(open(body).all(x).length, 0);
  assert.equal(open(body + "\n\n$x$").all(x).length, 1);
  assert(Locator.textOf(open(body).root).includes("Literal: $x$."));
});

test("equations keep TeX escapes, row breaks and punctuation before Markdown formatting", () => {
  const inline = "a\\,b + \\{x\\}";
  const aligned = "\\begin{aligned}\na &= b \\\\\nc &= d\n\\end{aligned}";
  const body = `$${inline}$ and $a*b*c$.\n\n$$\n${aligned}\n$$`;
  const scene = open(body);

  for (const formula of [inline, "a*b*c", aligned]) {
    assert.equal(scene.all(Locator.attr("title", formula)).length, 1);
    assert(Locator.textOf(scene.root).includes(formula));
  }
});

test("dollars inside a link address never change its destination", () => {
  const address = "https://example.com/$file$/";
  const scene = open(`[Read](${address})`);
  assert.equal(scene.all(Locator.attr("href", address)).length, 1);
  assert.equal(scene.all(Locator.attr("title", "file")).length, 0);
});

test("automatic and explicit links containing dollars leave other equations alone", () => {
  const address = "https://example.com/$file$/";

  for (const link of [address, `<${address}>`, `[read](${address})`]) {
    const scene = open(`${link}\n\n$x$`);
    assert.equal(scene.get(links).attrs?.href, address);
    assert.equal(scene.all(Locator.attr("title", "file")).length, 0);
    assert.equal(scene.all(Locator.attr("title", "x")).length, 1);
  }
});

test("dollar signs in separate table cells stay in their own cells", () => {
  const scene = open("| left | right |\n| --- | --- |\n| $x | y$ |\n| $z$ | 1 |");
  assert.deepEqual(
    scene.all(Locator.tag("td")).map((cell) => Locator.textOf(cell)),
    ["$x", "y$", "$z$", "1"],
  );
});

test("a multiline maths example inside quoted code keeps the original code", () => {
  const scene = open("> ```txt\n> $$\n> x\n> $$\n> ```");
  assert(Locator.textOf(scene.root).includes("$$\nx\n$$"));
});

test("only rendered equations count towards the shared limit", () => {
  const example = "```txt\n" + "$x$\n".repeat(200) + "```\n\n";
  const scene = open(example + "$y$ ".repeat(200) + "\n\n```math\nz\n```");
  assert.equal(scene.all(Locator.attr("title", "y")).length, 200);
  assert.equal(scene.all(Locator.attr("title", "z")).length, 0);
});
