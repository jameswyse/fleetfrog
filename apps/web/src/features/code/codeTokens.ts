import { detectLanguage } from "@speed-highlight/core/detect";
import * as grammars from "@speed-highlight/core/languages";
import { tokenizeWith, type ShjLanguageData, type ShjToken } from "@speed-highlight/core/tokenize";
import { Array as Arr, Predicate, Record, Struct } from "effect";

import { startsLog } from "@fleetfrog/protocol/transcript/pastedCode";

import type { EditedLine } from "../diff/editedLines.ts";

type CodeColour = "comment" | "string" | "keyword" | "number" | "inserted" | "deleted";

export interface ColouredRange {
  readonly from: number;
  readonly to: number;
  readonly colour: CodeColour;
}

const colours: { readonly [Token in ShjToken]?: CodeColour } = {
  cmnt: "comment",
  str: "string",
  esc: "string",
  kwd: "keyword",
  section: "keyword",
  num: "number",
  bool: "number",
  insert: "inserted",
  deleted: "deleted",
  err: "deleted",
};

const isGrammar = (value: unknown): value is ShjLanguageData =>
  Array.isArray(value) || (Predicate.hasProperty(value, "sub") && Array.isArray(value.sub));

const readsQuickly = Struct.omit({ ...grammars, "leanpub-md": grammars.leanpubMd }, [
  "html",
  "xml",
]);

const languages = Record.filter(readsQuickly, isGrammar);
const grammarNames = new Map(Object.entries(languages));

const otherNames = new Map(
  Object.entries({
    "c++": "c",
    cc: "c",
    cjs: "js",
    cpp: "c",
    cts: "ts",
    cs: "java",
    csharp: "java",
    console: "bash",
    dockerfile: "docker",
    golang: "go",
    h: "c",
    hpp: "c",
    javascript: "js",
    json5: "json",
    jsonc: "json",
    jsonl: "json",
    jsx: "js",
    kotlin: "java",
    kt: "java",
    kts: "java",
    makefile: "make",
    mk: "make",
    markdown: "md",
    mjs: "js",
    mts: "ts",
    patch: "diff",
    perl: "pl",
    python: "py",
    rust: "rs",
    scss: "css",
    sh: "bash",
    shell: "bash",
    swift: "java",
    trace: "plain",
    tsx: "ts",
    typescript: "ts",
    yml: "yaml",
    zsh: "bash",
  }),
);

function grammarFor(code: string, language: string | null) {
  if (startsLog(code)) {
    return grammars.log;
  }

  const name = language === null ? detectLanguage(code) : language.toLowerCase();

  return grammarNames.get(otherNames.get(name) ?? name);
}

const longGap = /\s{100}/;

const logColours = Struct.pick(colours, ["cmnt", "err", "str"]);

export function codeColours(code: string, language: string | null): ReadonlyArray<ColouredRange> {
  const grammar = grammarFor(code, language);
  const shown: typeof colours = grammar === grammars.log ? logColours : colours;
  const found: Array<ColouredRange> = [];
  let from = 0;

  if (grammar === undefined || longGap.test(code)) {
    return found;
  }

  tokenizeWith(
    code,
    grammar,
    (text, token) => {
      const to = from + text.length;
      const colour = token && shown[token];

      if (colour !== undefined && to > from) {
        found.push({ from, to, colour });
      }

      from = to;
    },
    { languages },
  );

  return found;
}

const languageOf = (path: string) => /[^./\\]*$/.exec(path)?.[0] ?? "";

export const fileColours = (code: string, path: string) => codeColours(code, languageOf(path));

interface PlacedLine extends EditedLine {
  readonly from: number;
}

function sideColours(
  lines: ReadonlyArray<PlacedLine>,
  side: "removed" | "added",
  language: string,
): ReadonlyArray<ColouredRange> {
  const read = lines.filter(({ kind }) => kind === "same" || kind === side);
  const coloured = codeColours(read.map(({ text }) => text).join("\n"), language);
  let start = 0;
  let first = 0;

  return read.flatMap(({ kind, text, from }) => {
    const [begin, end] = [start, start + text.length];
    start = end + 1;

    while ((coloured[first]?.to ?? Number.POSITIVE_INFINITY) <= begin) {
      first++;
    }

    const own: Array<ColouredRange> = [];

    for (let index = first; (coloured[index]?.from ?? Number.POSITIVE_INFINITY) < end; index++) {
      const found = coloured[index];

      if (found !== undefined && (kind === side || side === "added")) {
        own.push({
          from: from + Math.max(found.from, begin) - begin,
          to: from + Math.min(found.to, end) - begin,
          colour: found.colour,
        });
      }
    }

    return own;
  });
}

export function editColours(
  lines: ReadonlyArray<EditedLine>,
  path: string,
): ReadonlyArray<ColouredRange> {
  const language = languageOf(path);
  let from = 0;

  const placed = lines.map((line): PlacedLine => {
    const start = from;
    from += line.text.length;

    return { ...line, from: start };
  });

  if (!Arr.isArrayNonEmpty(placed)) {
    return [];
  }

  return Arr.groupWith(
    placed,
    (left, right) => (left.kind === "skipped") === (right.kind === "skipped"),
  )
    .filter(([first]) => first.kind !== "skipped")
    .flatMap((together) => [
      ...sideColours(together, "removed", language),
      ...sideColours(together, "added", language),
    ])
    .toSorted((left, right) => left.from - right.from);
}
