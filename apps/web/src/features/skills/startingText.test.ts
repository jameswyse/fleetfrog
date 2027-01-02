import { Schema } from "effect";
import { assert, test } from "ubqtest";
import { parse } from "yaml";

import { startingText } from "./startingText.ts";

const readFields = Schema.decodeUnknownSync(
  Schema.Struct({ name: Schema.String, description: Schema.String }),
);

const fieldsOf = (text: string) => readFields(parse(text.split("---\n")[1] ?? ""));

test("a new skill starts with its name, description and a title", () => {
  assert.equal(
    startingText("release-notes", "Write release notes."),
    "---\nname: release-notes\ndescription: Write release notes.\n---\n\n# Release notes\n",
  );
});

test("names and descriptions read back as the same text, whatever YAML would make of them", () => {
  for (const name of ["123", "true", "null", "on", "1e5", "0x1f", "mulch"]) {
    assert.deepEqual(fieldsOf(startingText(name, "Mulch.")), { name, description: "Mulch." });
  }

  for (const description of [
    "Use when: pruning",
    "yes",
    "Prune # not a comment",
    "- a list",
    "'quoted' and \"double\"",
    "two\nlines",
    "---",
    "{braces}",
    "Ends with a colon:",
    "2026-01-01",
    "café, naïve (日本語)",
  ]) {
    assert.deepEqual(fieldsOf(startingText("mulch", description)), { name: "mulch", description });
  }
});
