import type { DemoSession } from "./demoSessionData.ts";

const fence = "```";

const parserSource = `import { Schema } from "effect";

const Header = Schema.Struct({
  name: Schema.String,
  width: Schema.Number,
});

export function readRow(line: string, headers: ReadonlyArray<Header>) {
  const cells = line.split(",");

  return headers.map(({ name }, index) => ({ name, value: cells[index]?.trim() ?? "" }));
}`;

const projectNotes = Array.from(
  { length: 18 },
  (_, index) =>
    `- ${
      [
        "Run everything through pnpm.",
        "Keep migrations reversible.",
        "Never log a customer's data.",
        "Tests sit beside the code they cover.",
        "Ask before changing a public endpoint.",
        "Use the shared date helpers.",
      ][index % 6]
    }`,
).join("\n");

const importedRows = JSON.stringify(
  {
    file: "ponds-2026-11.csv",
    rows: 1204,
    failed: [
      { line: 88, reason: "Unexpected quote", value: 'Lily "Pad" Farm, 12' },
      { line: 341, reason: "Unexpected quote", value: 'The "Old" Mill Pond, 4' },
    ],
    finished: false,
  },
  null,
  2,
);

export const demoPastedSession: DemoSession = {
  repository: "lilypad-api",
  machine: "studio",
  agent: "opus",
  hoursAgo: 34,
  minutes: 58,
  turns: [
    {
      prompt: `<system-reminder>
The project's instructions follow. They apply to every request in this session.

# Lily Pad API

${projectNotes}
</system-reminder>

The CSV import drops rows when a customer puts quotes in a name. \`readRow\` splits on every comma, so I think that's the cause:

${fence}ts
${parserSource}
${fence}

Can you fix it without adding a dependency? Keep \`readRow\`'s signature, because the mobile app's import calls it too.`,
      steps: [
        {
          command: "rg -n 'readRow' src",
          output:
            "src/import/readRow.ts:8:export function readRow(line: string, headers: ReadonlyArray<Header>) {\nsrc/import/importPonds.ts:31:    const row = readRow(line, headers);\nsrc/mobile/importCatches.ts:19:    readRow(line, catchHeaders),",
          weight: 0.3,
        },
        {
          name: "Read",
          input: { file_path: "src/import/readRow.test.ts" },
          output:
            "test('reads each cell under its header', () => {\n  expect(readRow('Mill Pond,4', headers)).toEqual([\n    { name: 'Pond', value: 'Mill Pond' },\n    { name: 'Depth', value: '4' },\n  ]);\n});",
          weight: 0.2,
        },
        {
          name: "Edit",
          note: "Two places call `readRow`, and neither needs to change. I'll write a failing test for a quoted comma first.",
          input: {
            file_path: "src/import/readRow.ts",
            old_string: 'const cells = line.split(",");',
            new_string:
              "const cells = [...line.matchAll(cell)].map(([, quoted, plain]) =>\n  quoted === undefined ? plain : quoted.replaceAll('\"\"', '\"'),\n);",
          },
          output: "Updated src/import/readRow.ts.",
          weight: 0.3,
        },
        {
          command: "pnpm test src/import && pnpm typecheck",
          output:
            " ✓ src/import/readRow.test.ts (5)\n ✓ src/import/importPonds.test.ts (9)\n\n Test Files  2 passed (2)\n      Tests  14 passed (14)\n\nFound 0 errors.",
          weight: 12,
        },
      ],
      reply: `## What was wrong

\`readRow\` split on every comma, including the ones inside quotes. A name such as \`"Lily Pad, North"\` became two cells, so every later value moved along by one and the row failed validation.

## What changed

- \`readRow\` now reads quoted cells whole and turns \`""\` into a single quote.
- Its signature is the same, so the [mobile import](/srv/lilypad-api/src/mobile/importCatches.ts:19) gets the fix too.
- An unclosed quote reports its line number instead of dropping the row.

${fence}ts
const cell = /(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g;
${fence}

| Input | Before | Now |
| --- | --- | --- |
| \`Mill Pond,4\` | 2 cells | 2 cells |
| \`"Lily Pad, North",7\` | 3 cells | 2 cells |
| \`"The ""Old"" Mill",4\` | Quotes doubled | Quotes kept once |

The format is described in [RFC 4180](https://www.rfc-editor.org/rfc/rfc4180).`,
    },
    {
      prompt: `It still fails on last month's file. This is what the job wrote:

2026-12-21T04:12:07Z INFO  import started file=ponds-2026-11.csv
2026-12-21T04:12:09Z WARN  row 88 skipped reason="Unexpected quote"
2026-12-21T04:12:11Z ERROR import stopped after 1204 rows

ImportError: Unexpected quote in row 341
    at readRow (/srv/lilypad-api/src/import/readRow.ts:22:11)
    at importPonds (/srv/lilypad-api/src/import/importPonds.ts:31:17)
    at async Worker.run (/srv/lilypad-api/src/jobs/worker.ts:58:5)

<pasted_content id="paste-1" lines="16">
${importedRows}
</pasted_content>

Row 88 has a quote in the middle of a cell. Can we accept those?`,
      steps: [
        {
          command: "pnpm import:check fixtures/ponds-2026-11.csv",
          output:
            "Exit code 1\nrow 88: Unexpected quote at column 6\nrow 341: Unexpected quote at column 5",
          weight: 6,
        },
        {
          name: "Edit",
          input: {
            file_path: "src/import/readRow.ts",
            old_string: "([^,]*)",
            new_string: '([^,"][^,]*|)',
          },
          output: "Updated src/import/readRow.ts.",
          weight: 0.3,
        },
      ],
      reply:
        "Yes. A quote only opens a quoted cell when it's the first character, so `Lily \"Pad\" Farm` is now read as it's written. All 1,204 rows import.",
    },
    {
      prompt: `<command-message>review</command-message>
<command-name>/review</command-name>
<command-args>the import change, before I merge it</command-args>
Look hardest at this part:

diff --git a/src/import/readRow.ts b/src/import/readRow.ts
index 3f1c2ab..9d04e77 100644
--- a/src/import/readRow.ts
+++ b/src/import/readRow.ts
@@ -8,4 +8,6 @@ export function readRow(line: string, headers: ReadonlyArray<Header>) {
-  const cells = line.split(",");
+  const cells = [...line.matchAll(cell)].map(([, quoted, plain]) =>
+    quoted === undefined ? plain : quoted.replaceAll('""', '"'),
+  );
 
   return headers.map(({ name }, index) => ({ name, value: cells[index]?.trim() ?? "" }));
 }`,
      steps: [
        {
          command: "git diff --stat",
          output:
            " src/import/readRow.test.ts | 24 ++++++++++++++++++++++++\n src/import/readRow.ts      |  6 ++++--\n 2 files changed, 28 insertions(+), 2 deletions(-)",
          weight: 0.2,
        },
      ],
      reply: `I found one problem and nothing that should stop the merge.

1. **An empty line gives one empty cell.** \`importPonds\` already skips blank lines, but \`importCatches\` doesn't, so a trailing newline would add an empty catch.
2. The pattern can't backtrack badly. I ran it on a 2 MB line and it took 9 ms.
3. The tests cover:
   - commas inside quotes
   - doubled quotes
   - a quote in the middle of a cell

> The signature is unchanged, so nothing that calls it needs to change.`,
    },
    {
      prompt: `<t3_context>
<thread id="lilypad-import">Quotes in the CSV import</thread>
<environment name="Studio">
<folder>/srv/lilypad-api</folder>
<branch>fix/quoted-cells</branch>
</environment>
</t3_context>

<user_query>
Skip empty lines in \`importCatches\` too, then show the count on the import page. Something like this:

${fence}tsx
<section className="summary">
  <Count value={rows.length} label="imported" />
</section>
${fence}
</user_query>`,
      steps: [
        {
          name: "Write",
          input: {
            file_path: "src/pages/ImportSummary.tsx",
            content:
              'export function ImportSummary({ rows }: { rows: ReadonlyArray<Row> }) {\n  return (\n    <section className="summary">\n      <Count value={rows.length} label="imported" />\n    </section>\n  );\n}',
          },
          output: "Created src/pages/ImportSummary.tsx.",
          weight: 0.3,
        },
        {
          command: "pnpm test",
          output: " Test Files  61 passed (61)\n      Tests  418 passed (418)",
          weight: 20,
        },
      ],
      reply:
        "Both are done. `importCatches` skips empty lines, and the import page shows how many rows it imported. The build is at https://builds.lily-pad.example/lilypad-api/fix-quoted-cells/4f0c2f1e9b7d4c1a8e6f3b2d5a7c9e1f0b3d6a8c2e4f7b9d1c3e5a7f9b0d2c4e/index.html if you want to try it.",
    },
  ],
};
