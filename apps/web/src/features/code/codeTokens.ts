import { detectLanguage } from "@speed-highlight/core/detect";
import * as grammars from "@speed-highlight/core/languages";
import { tokenizeWith, type ShjLanguageData, type ShjToken } from "@speed-highlight/core/tokenize";
import { Predicate, Record, Struct } from "effect";

import { startsLog } from "@fleetfrog/protocol/transcript/pastedCode";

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
    cpp: "c",
    cs: "java",
    csharp: "java",
    console: "bash",
    dockerfile: "docker",
    golang: "go",
    h: "c",
    javascript: "js",
    json5: "json",
    jsonc: "json",
    jsonl: "json",
    jsx: "js",
    kotlin: "java",
    makefile: "make",
    markdown: "md",
    mjs: "js",
    patch: "diff",
    perl: "pl",
    python: "py",
    rust: "rs",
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
