import { Redacted } from "effect";
import { HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { ToolInput } from "./ToolInput.ts";

const open = (body: string, phrase = "", editedLine: number | null = null) =>
  HtmlScene.start(ToolInput, {
    body,
    text: Redacted.make(phrase),
    match: null,
    wanted: false,
    editedLine,
  });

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

const signs = { removed: Locator.tag("del"), added: Locator.tag("ins") };

const changedLines = (scene: ReturnType<typeof open>) => ({
  removed: scene.all(signs.removed).map(Locator.textOf),
  added: scene.all(signs.added).map(Locator.textOf),
});

const replacements = {
  "Claude Code": {
    file_path: "pump.ts",
    old_string: "start();\nlift(40);\nstop();",
    new_string: "start();\nlift(60);\nrest();\nstop();",
    replace_all: false,
  },
  Pi: {
    edits: [
      { newText: "lift(60);", oldText: "lift(40);" },
      { newText: "rest();\nstop();", oldText: "stop();" },
    ],
    path: "pump.ts",
  },
  OpenCode: {
    path: "pump.ts",
    oldString: "lift(40);\nstop();\n",
    newString: "lift(60);\nrest();\nstop();\n",
  },
  "Grok Build": {
    path: "pump.ts",
    old_string: "lift(40);\nstop();",
    new_string: "lift(60);\nrest();\nstop();",
  },
};

for (const [agent, input] of Object.entries(replacements)) {
  test(`an edit by ${agent} shows the lines it changed`, () => {
    const scene = open(JSON.stringify(input));

    assert.deepEqual(changedLines(scene), {
      removed: ["lift(40);"],
      added: ["lift(60);", "rest();"],
    });
    assert.equal(scene.all(names).length, 0);
    assert.contains(Locator.textOf(scene.root), "pump.ts");
  });
}

const numberedLines = (scene: ReturnType<typeof open>) =>
  [Locator.tag("span"), signs.removed, signs.added]
    .flatMap((lines) => scene.all(lines))
    .flatMap((line) =>
      line.attrs?.["data-line"] === undefined
        ? []
        : [`${line.attrs["data-line"]}${Locator.textOf(line)}`.trim()],
    );

test("an edit is numbered from the line it was made at", () => {
  const input = JSON.stringify(replacements["Claude Code"]);

  assert.deepEqual(numberedLines(open(input, "", 98)), [
    "98 start();",
    "101 stop();",
    "99 lift(40);",
    "99 lift(60);",
    "100 rest();",
  ]);
  assert.deepEqual(numberedLines(open(input)), []);
});

test("several edits in one call have no line numbers, because only one place is known", () => {
  assert.deepEqual(numberedLines(open(JSON.stringify(replacements.Pi), "", 98)), []);
});

test("an edit that only adds or only removes text shows no other change", () => {
  const edited = (old_string: string, new_string: string) =>
    changedLines(open(JSON.stringify({ file_path: "pump.ts", old_string, new_string })));

  assert.deepEqual(edited("rest();", ""), { removed: ["rest();"], added: [] });
  assert.deepEqual(edited("", "rest();"), { removed: [], added: ["rest();"] });
});

test("changes at both ends of a long edit leave the lines between them unchanged", () => {
  const between = Array.from({ length: 2000 }, (_, index) => `lift(${index});`);

  const scene = open(
    JSON.stringify({
      file_path: "pump.ts",
      old_string: ["start();", ...between, "stop();"].join("\n"),
      new_string: ["prime();", ...between, "drain();"].join("\n"),
    }),
  );

  assert.deepEqual(changedLines(scene), {
    removed: ["start();", "stop();"],
    added: ["prime();", "drain();"],
  });
});

const patch = `*** Begin Patch
*** Update File: pump.ts
@@ function water()
 start();
-lift(40);
+lift(60);
*** Add File: valve.ts
+open();
*** Delete File: tap.ts
*** End Patch`;

const patched = { removed: ["lift(40);"], added: ["lift(60);", "open();"] };

const patchCalls = {
  "on its own": patch,
  "in a field": JSON.stringify({ patchText: patch }),
  "in a shell command": JSON.stringify({
    cmd: `apply_patch <<'EOF'\n${patch}\nEOF`,
    workdir: "/srv",
  }),
  "in a script": `const patch = \`${patch}\`;\nawait tools.apply_patch(patch);`,
  "quoted in a script": `await tools.apply_patch(${JSON.stringify(patch)});`,
};

for (const [place, body] of Object.entries(patchCalls)) {
  test(`a patch ${place} shows each file it changed`, () => {
    const scene = open(body);
    const text = Locator.textOf(scene.root);

    assert.deepEqual(changedLines(scene), patched);
    assert.notContains(text, "Begin Patch");

    for (const shown of ["pump.ts", "valve.ts", "New file", "tap.ts", "Deleted file"]) {
      assert.contains(text, shown);
    }
  });
}

test("only the new files in a patch have line numbers", () => {
  const twoLines = patch.replace("+open();", "+open();\n+close();");
  assert.deepEqual(numberedLines(open(twoLines)), ["1 open();", "2 close();"]);
});

test("a new file has no line numbers after text that was removed from it", () => {
  const withKey = patch.replace("+open();", "+const key = `[redacted]`;\n+open();");

  assert.deepEqual(numberedLines(open(withKey)), ["1 const key = `[redacted]`;", "open();"]);
});

test("a script around a patch is still shown", () => {
  const scene = open(patchCalls["in a script"]);
  assert.contains(Locator.textOf(scene.root), "await tools.apply_patch(patch);");
});

test("a patch can change a line that holds the text that ends a patch", () => {
  const ending = String.raw`const end = "\n*** End Patch";`;
  const body = patch.replace("+lift(60);", () => `+${ending}`);
  const script = `await tools.apply_patch(${JSON.stringify(body)});`;

  for (const recorded of [body, JSON.stringify(body), script]) {
    assert.deepEqual(changedLines(open(recorded)).added, [ending, "open();"]);
  }
});

test("a patch in a script's template shows its text without the script's escapes", () => {
  const line = "const place = `${row}\\t`;";
  const body = patch.replace("lift(60);", () => line);
  const escaped = body.replace(/[\\`$]/g, "\\$&");

  assert.deepEqual(changedLines(open(`await tools.apply_patch(\`${escaped}\`);`)).added, [
    line,
    "open();",
  ]);
  assert.deepEqual(changedLines(open(`apply_patch <<'EOF'\n${body}\nEOF`)).added, [
    line,
    "open();",
  ]);
});

test("a command that only saves a patch shows no file as changed", () => {
  const scene = open(JSON.stringify({ cmd: `cat > notes.patch <<'EOF'\n${patch}\nEOF` }));

  assert.deepEqual(changedLines(scene), { removed: [], added: [] });
  assert.notContains(Locator.textOf(scene.root), "Deleted file");
});

test("a patch written to a file is shown as that file's content", () => {
  const scene = open(JSON.stringify({ file_path: "pump.patch", content: patch }));

  assert.deepEqual(scene.all(names).map(Locator.textOf), ["file_path", "content"]);
  assert.deepEqual(changedLines(scene), { removed: [], added: [] });
});

test("input with characters recorded as escapes is still shown as fields", () => {
  const scene = open(String.raw`{"file_path":"pump.html","content":"\u003cp>caf\u00e9\u003c\/p>"}`);

  assert.deepEqual(scene.all(names).map(Locator.textOf), ["file_path", "content"]);
  assert.contains(Locator.textOf(scene.root), "<p>café</p>");
});

test("a match in the name of a field that holds a patch is shown in the recorded input", () => {
  const scene = open(patchCalls["in a field"], "patchText");
  assert.equal(scene.all(marks).length, 1);
  assert.equal(Locator.textOf(scene.root), patchCalls["in a field"]);
});

test("a patch that can't be read is shown as it was recorded", () => {
  for (const body of [
    patch.replace("-lift(40);", "lift(40);"),
    patch.replace("*** End Patch", ""),
  ]) {
    assert.equal(Locator.textOf(open(body).root), body);
  }
});

test("a match in a line that an edit kept stands for both of its places", () => {
  const scene = open(JSON.stringify(replacements["Claude Code"]), "stop");
  assert.deepEqual(
    scene.all(marks).map(({ attrs }) => attrs?.["data-match"]),
    ["0 1"],
  );
});
