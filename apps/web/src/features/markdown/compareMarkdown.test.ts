import { assert, test } from "ubqtest";

import { compareMarkdown } from "./compareMarkdown.ts";

import type { Markdown } from "effect/ui/html";

const marked = (name: string, words: string) =>
  name === "Removed" ? `[-${words}-]` : name === "Added" ? `{+${words}+}` : `<${name} ${words}>`;

const inline = (content: ReadonlyArray<Markdown.Inline>): string =>
  content
    .map((node) => {
      switch (node._tag) {
        case "Text":
          return node.value;
        case "InlineCode":
          return `\`${node.value}\``;
        case "InlineIsland":
          return node.name === "FootnoteLink" ? "<note>" : marked(node.name, inline(node.content));
        case "Strong":
          return `**${inline(node.content)}**`;
        case "Link":
          return `${inline(node.content)}(${node.url})`;
        case "Image":
          return `<picture ${node.url}>`;
        case "Emphasis":
        case "Strikethrough":
        case "HardBreak":
          return node._tag;

        default: {
          const _exhaustive: never = node;

          return _exhaustive;
        }
      }
    })
    .join("");

const cells = ({ cells: row }: Markdown.TableRow) =>
  row.map(({ content }) => inline(content)).join(" | ");

const block = (node: Markdown.Block): string => {
  switch (node._tag) {
    case "Heading":
      return `# ${inline(node.content)}`;
    case "Paragraph":
      return inline(node.content);
    case "List":
      return node.items.map(({ blocks }) => `* ${blocks.map(block).join(" / ")}`).join("\n");
    case "Table":
      return [node.headerRow, ...node.bodyRows].map(cells).join("\n");
    case "CodeBlock":
      return `code ${node.value}`;
    case "Island":
      return node.name === "ChangedCode"
        ? `code ${node.attributes.before} > ${node.attributes.after}`
        : marked(node.name, node.blocks.map(block).join(" / "));
    case "Blockquote":
    case "ThematicBreak":
      return node._tag;

    default: {
      const _exhaustive: never = node;

      return _exhaustive;
    }
  }
};

const read = (before: string, after: string) => compareMarkdown({ text: before }, { text: after });

const compared = (before: string, after: string) => read(before, after).document.blocks.map(block);

test("changed words are marked in place, inside the formatting around them", () => {
  assert.deepEqual(
    compared(
      "# Pump\n\nFill it with **clean fresh** water from the tank.",
      "# Pump\n\nFill it with **cold spring** water from the tank.",
    ),
    ["# Pump", "Fill it with [-**clean fresh**-]{+**cold spring**+} water from the tank."],
  );
});

test("a link that now goes somewhere else is marked, though its words are the same", () => {
  assert.deepEqual(
    compared(
      "See the [manual](https://a.example) first.",
      "See the [manual](https://b.example) first.",
    ),
    ["See the [-manual(https://a.example)-]{+manual(https://b.example)+} first."],
  );
});

test("a rewritten paragraph shows both versions, and one added before it doesn't hide its edit", () => {
  assert.deepEqual(compared("Drain the tank.", "Order twelve new valves."), [
    "[-Drain the tank.-]",
    "{+Order twelve new valves.+}",
  ]);

  assert.deepEqual(
    compared("The pump runs at noon.", "Check the fuse.\n\nThe pump runs at dusk."),
    ["{+Check the fuse.+}", "The pump runs at [-noon-]{+dusk+}."],
  );
});

test("list items, ticked tasks and table cells are marked where they changed", () => {
  assert.deepEqual(compared("- Hose\n- Old valve\n- Clamp", "- Hose\n- Clamp\n- Spare filter"), [
    "* Hose\n* [-Old valve-]\n* Clamp\n* {+Spare filter+}",
  ]);

  assert.deepEqual(compared("- [ ] Order hose\n- [ ] Fit it", "- [x] Order hose\n- [ ] Fit it"), [
    "* [-Order hose-]\n* {+Order hose+}\n* Fit it",
  ]);

  assert.deepEqual(
    compared(
      "| Part | Cost |\n| - | - |\n| Hose | 12 |\n| Clamp | 3 |",
      "| Part | Cost |\n| - | - |\n| Hose | 15 |\n| Seal | 1 |\n| Clamp | 3 |",
    ),
    ["Part | Cost\nHose | [-12-]{+15+}\n{+Seal+} | {+1+}\nClamp | 3"],
  );
});

test("a changed code block keeps both versions, to compare by line", () => {
  assert.deepEqual(compared("```sh\nrun 1\n```", "```sh\nrun 2\n```"), ["code run 1 > run 2"]);
});

test("a change inside a closed section opens it", () => {
  const section = (words: string) =>
    `<details>\n<summary>Wiring</summary>\n\nUse the ${words} cable here.\n\n</details>`;

  const [shown] = read(section("red"), section("blue")).document.blocks;
  assert.equal(shown?._tag === "Island" && shown.attributes.open, "yes");
  assert.deepEqual(compared(section("red"), section("blue")), [
    "<Section <Summary Wiring> / Use the [-red-]{+blue+} cable here.>",
  ]);
});

test("a footnote added earlier doesn't mark the ones after it as changed", () => {
  const { isSame, footnotes, document } = read(
    "Prime it.\n\nRun it.[^run]\n\n[^run]: Ten minutes.",
    "Prime it.[^prime]\n\nRun it.[^run]\n\n[^prime]: Slowly.\n\n[^run]: Ten minutes.",
  );

  assert.equal(isSame, false);
  assert.deepEqual(document.blocks.map(block), [
    "Prime it.{+<note>+}",
    "Run it.<note>",
    "{+<Footnote Slowly.>+}",
    "<Footnote Ten minutes.>",
  ]);
  assert.deepEqual(
    footnotes.map(({ id }) => id),
    ["prime", "run", "run"],
  );
});

test("long unchanged stretches fold, with one part left on each side of a change", () => {
  const parts = ["One.", "Two.", "Three.", "Four.", "Five.", "Six."];
  const before = [...parts, "It opens at nine.", ...parts].join("\n\n");
  const after = [...parts, "It opens at ten.", ...parts].join("\n\n");

  assert.deepEqual(compared(before, after), [
    "<Unchanged One. / Two. / Three. / Four. / Five.>",
    "Six.",
    "It opens at [-nine-]{+ten+}.",
    "One.",
    "<Unchanged Two. / Three. / Four. / Five. / Six.>",
  ]);
});

test("a picture saved again under the same name is marked, and one that didn't change isn't", () => {
  const pictured = (words: string, versions: Record<string, string>) => ({
    text: `${words}\n\n![Flow](flow.png)\n\n![Tank](tank.png)`,
    pictureAt: (url: string) => versions[url],
  });

  const { document } = compareMarkdown(
    pictured("_Pump_", { "flow.png": "1/flow.png", "tank.png": "1/tank.png" }),
    pictured("*Pump*", { "flow.png": "2/flow.png", "tank.png": "1/tank.png" }),
  );

  assert.deepEqual(document.blocks.map(block), [
    "Emphasis",
    "[-<picture flow.png>-]",
    "{+<picture flow.png>+}",
    "<picture tank.png>",
  ]);
});

test("one changed word is marked in a long paragraph, and in the ones after it", () => {
  const long = "Check the seal. ".repeat(1_100);

  const before = `${long}Now.\n\nThe tank holds ten litres.`;
  const after = `${long}Later.\n\nThe tank holds twelve litres.`;

  assert.deepEqual(compared(before, after), [
    `${long}[-Now-]{+Later+}.`,
    "The tank holds [-ten-]{+twelve+} litres.",
  ]);
});

test("a long outline with every item reworded shows both versions without trying every pair", () => {
  const outline = (word: string, depth = 5, indent = ""): string =>
    depth === 0
      ? ""
      : Array.from(
          { length: 5 },
          (_, index) => `${indent}- ${word}${index}\n${outline(word, depth - 1, indent + "  ")}`,
        ).join("");

  const { document } = read(outline("hose"), outline("valve"));

  assert.equal(document.blocks.length, 2);
});

test("documents that only write their Markdown differently are the same", () => {
  assert.equal(read("Fill the tank\nslowly.", "Fill the\ntank  slowly.").isSame, true);

  const { isSame, document } = read("*Pump*\n\n* Hose", "_Pump_\n\n- Hose");
  assert.equal(isSame, true);
  assert.deepEqual(document.blocks.map(block), ["Emphasis", "* Hose"]);
});
