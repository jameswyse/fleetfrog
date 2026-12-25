import { assert, describe, test } from "ubqtest";

import { promptParts, type PromptPart } from "./promptParts.ts";

type Outline = readonly [kind: string, ...ReadonlyArray<unknown>];

function outline(source: string, cut = false) {
  const read = ({ from, to }: { readonly from: number; readonly to: number }) =>
    source.slice(from, to);

  const describePart = (part: PromptPart): Outline => {
    switch (part.kind) {
      case "text":
        return ["text", read(part)];
      case "code":
        return ["code", part.language, read(part.body)];
      case "tagged":
        return [part.name, part.attributes, part.parts.map(describePart)];

      default: {
        const _exhaustive: never = part;

        return _exhaustive;
      }
    }
  };

  return promptParts(source, { cut }).map(describePart);
}

describe("tagged blocks", () => {
  test("a very long tag name doesn't stall the reader", () => {
    const name = `P${"e".repeat(100_000)}-`;

    assert.deepEqual(outline(`<${name}/>`), [[name, "", []]]);
  });

  test("a block a program added is told apart from the words around it", () => {
    assert.deepEqual(
      outline("<system-reminder>\nUse pnpm.\n</system-reminder>\n\nFix the import."),
      [
        ["system-reminder", "", [["text", "Use pnpm."]]],
        ["text", "Fix the import."],
      ],
    );
  });

  test("a block holds the blocks inside it, with their attributes", () => {
    assert.deepEqual(
      outline(
        '<t3_context>\n<thread id="a1">Import</thread>\n<place><folder>/srv</folder><branch>v1</branch></place>\n</t3_context>',
      ),
      [
        [
          "t3_context",
          "",
          [
            ["thread", 'id="a1"', [["text", "Import"]]],
            [
              "place",
              "",
              [
                ["folder", "", [["text", "/srv"]]],
                ["branch", "", [["text", "v1"]]],
              ],
            ],
          ],
        ],
      ],
    );
  });

  test("a block inside another of the same name closes first", () => {
    assert.deepEqual(outline("<note>\na\n<note>b</note>\nc\n</note>"), [
      [
        "note",
        "",
        [
          ["text", "a"],
          ["note", "", [["text", "b"]]],
          ["text", "c"],
        ],
      ],
    ]);
  });

  test("a tag that is never closed stays as it was typed", () => {
    const source = "<system-reminder>\nUse pnpm.\n\nFix the import.";
    assert.deepEqual(outline(source), [["text", source]]);
  });

  test("a tag whose end hasn't loaded yet already holds what has", () => {
    assert.deepEqual(outline("Hi\n<system-reminder>\nUse pn", true), [
      ["text", "Hi"],
      ["system-reminder", "", [["text", "Use pn"]]],
    ]);
  });

  test("a tag in the middle of a sentence stays in the sentence", () => {
    for (const source of [
      "Rename <file>a.ts</file> to b.ts",
      "<file>a.ts</file> is wrong",
      "Close the `<system-reminder>` tag\nand the `</system-reminder>` one",
    ]) {
      assert.deepEqual(outline(source), [["text", source]]);
    }
  });

  test("a task's summary is a field, though HTML has a summary too", () => {
    assert.deepEqual(outline("<task>\n<summary>Done</summary>\n</task>"), [
      ["task", "", [["summary", "", [["text", "Done"]]]]],
    ]);
  });
});

describe("markup", () => {
  test("HTML and components pasted without a fence are code, with everything inside them", () => {
    const html = '<div class="row">\n  <my-count>4</my-count>\n</div>';
    const component = "<Count\n  value={4}\n/>";
    assert.deepEqual(outline(`Why?\n${html}`), [
      ["text", "Why?"],
      ["code", "html", html],
    ]);
    assert.deepEqual(outline(component), [["text", component]]);
  });

  test("tags inside a fence are code", () => {
    const code = "<system-reminder>\nhi\n</system-reminder>";
    assert.deepEqual(outline("```xml\n" + code + "\n```"), [["code", "xml", code]]);
  });
});

describe("fences", () => {
  test("a fence that is never closed ends with the block that holds it", () => {
    assert.deepEqual(outline("<paste>\n```ts\nlet a\n</paste>\nWhat is this?"), [
      ["paste", "", [["code", "ts", "let a"]]],
      ["text", "What is this?"],
    ]);
  });

  test("a longer fence holds a shorter one", () => {
    assert.deepEqual(outline("````md\n```\na\n```\n````"), [["code", "md", "```\na\n```"]]);
  });
});

describe("code pasted without a fence", () => {
  const pasted: ReadonlyArray<readonly [name: string, language: string | null, code: string]> = [
    ["a diff", "diff", "diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,3 +1,3 @@\n-a\n+b\n\n c"],
    [
      "a stack trace",
      "trace",
      "TypeError: x is not a function\n    at run (/srv/a.ts:4:2)\n    at async main (/srv/b.ts:9:1)",
    ],
    [
      "a Python traceback",
      "trace",
      "Traceback (most recent call last):\n  File \"a.py\", line 1, in <module>\n    run()\nNameError: name 'run' is not defined",
    ],
    ["JSON", "json", '{\n  "a": "}",\n  "b": [1, 2]\n}'],
    ["a log", "log", "2026-12-21T04:12:07Z started\n2026-12-21T04:12:09Z stopped"],
    ["statements", null, "const a = 1;\nconst b = 2;\n\nif (a) {\n  run(b);\n}"],
  ];

  for (const [name, language, code] of pasted) {
    test(`${name} is code, and the words around it aren't`, () => {
      assert.deepEqual(outline(`This is it:\n${code}\nWhat now?`), [
        ["text", "This is it:"],
        ["code", language, code],
        ["text", "What now?"],
      ]);
    });
  }

  test("ordinary writing stays as it was typed", () => {
    for (const source of [
      "Import the rows; keep the totals;\nthen check each one",
      "- first\n  - second\n  - third",
      "Keep these:\n- the first row;\n- the second row;\n- the last row;",
      "[1] is right\n[2] is wrong",
      "{not json}\nor this",
      "12:30:00 is when it ran",
      "Error handling is missing.\nCan you add it?",
      "--- \nA rule above",
    ]) {
      assert.deepEqual(outline(source), [["text", source]]);
    }
  });
});

test("a type at the end of a line doesn't swallow the lines after it while text loads", () => {
  const source = "Return Promise<string>\nand update both callers.";

  assert.deepEqual(outline(source, true), [["text", source]]);
});

test("no character is lost or moved, whatever the prompt holds", () => {
  const pieces = [
    "<a-b>",
    "</a-b>",
    '<c x="1">',
    "</c>",
    "<div>",
    "</div>",
    "```",
    "```ts",
    "{",
    "}",
    '"k": 1',
    "text",
    "\n",
    "\n",
    "\n\n",
    "  ",
    "`",
    "@@ -1 +1 @@",
    "-a",
    "--- ",
    "+++ x",
  ];

  let seed = 7;

  const next = () => {
    seed = (seed * 48_271) % 2_147_483_647;

    return seed;
  };

  for (let round = 0; round < 3000; round++) {
    const source = Array.from(
      { length: 1 + (next() % 24) },
      () => pieces[next() % pieces.length] ?? "",
    ).join("");

    const check = (parts: ReadonlyArray<PromptPart>, from: number, to: number) => {
      let cursor = from;

      for (const part of parts) {
        assert(part.from >= cursor && part.to > part.from, JSON.stringify(source));
        assert.equal(source.slice(cursor, part.from).trim(), "", JSON.stringify(source));

        if (part.kind === "tagged") {
          check(part.parts, part.body.from, part.body.to);
        }

        cursor = part.to;
      }

      assert.equal(source.slice(cursor, to).trim(), "", JSON.stringify(source));
    };

    check(promptParts(source, { cut: round % 2 === 0 }), 0, source.length);
  }
});

const many = 20_000;

function checkLongPrompt(source: string) {
  assert.notEqual(promptParts(source, { cut: true }).length, 0, source.slice(0, 10));
}

test("long prompts with repeated lines finish within the time limit", () => {
  for (const line of ["<a-b>", "</a-b>", "```ts", "{", "[", "<c x='", "a();", "~~~~x"]) {
    checkLongPrompt(`${line}\n`.repeat(many));
  }
});

test("long prompts without line breaks finish within the time limit", () => {
  for (const piece of [")", "~", "`", "<a '", "}; ", " "]) {
    checkLongPrompt(`${piece.repeat(many * 5)}x\``);
  }
});

test("long runs of whitespace before tags finish within the time limit", () => {
  const spaces = "\t".repeat(many * 20);

  checkLongPrompt(spaces + "<a-b>".repeat(many * 4));
  checkLongPrompt(`${spaces}x${"<a-b/>".repeat(many * 4)}`);
});

test("successively shorter fences finish within the time limit", () => {
  const fences = Array.from({ length: 400 }, (_, index) => `${"`".repeat(403 - index)}x\n`);

  checkLongPrompt(fences.join("") + "\n".repeat(many * 20));
});
