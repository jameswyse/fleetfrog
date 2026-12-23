import type { SourceLine } from "./sourceLines.ts";

export interface PastedCode {
  readonly last: number;
  readonly language: string | null;
}

interface Lines {
  readonly count: number;
  readonly read: (index: number) => string;
}

type Recogniser = (lines: Lines, first: number) => PastedCode | null;

function lastWhile({ count, read }: Lines, first: number, holds: (text: string) => boolean) {
  let last = first;

  while (last + 1 < count && holds(read(last + 1))) {
    last++;
  }

  return last;
}

const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/;

const diffHeader =
  /^(?:diff --git |index [\da-f]+\.\.|--- \S|\+\+\+ \S|new file mode |deleted file mode |old mode |new mode |similarity index |rename (?:from|to) |copy (?:from|to) |Binary files )/;

function hunkEnd(lines: Lines, first: number) {
  const [, before = "1", after = "1"] = hunk.exec(lines.read(first)) ?? [];
  let removed = Number(before);
  let added = Number(after);
  let last = first;

  while (removed > 0 || added > 0) {
    const [mark = " "] = lines.read(last + 1);

    if (last + 1 >= lines.count || !" +-\\".includes(mark)) {
      break;
    }

    last++;
    removed -= mark === " " || mark === "-" ? 1 : 0;
    added -= mark === " " || mark === "+" ? 1 : 0;
  }

  return lines.read(last + 1).startsWith("\\ ") ? last + 1 : last;
}

const diff: Recogniser = (lines, first) => {
  const start = lines.read(first);

  const opens =
    start.startsWith("diff --git ") ||
    hunk.test(start) ||
    (/^--- \S/.test(start) && /^\+\+\+ \S/.test(lines.read(first + 1)));

  if (!opens) {
    return null;
  }

  let last = first - 1;

  for (;;) {
    const next = lines.read(last + 1);

    if (hunk.test(next)) {
      last = hunkEnd(lines, last + 1);
    } else if (diffHeader.test(next)) {
      last++;
    } else {
      return { last, language: "diff" };
    }
  }
};

const errorLine =
  /^(?:Uncaught |Caused by: |Exception in thread "[^"]*" )?[\w$.]*(?:Error|Exception)\b/;

const frame = /^\s+at \S.*(?:[:)\]>]|:\d+)$|^\s+\.\.\. \d+ (?:more|common frames omitted)$/;
const mostMessageLines = 6;

const trace: Recogniser = (lines, first) => {
  const start = lines.read(first);

  if (start === "Traceback (most recent call last):") {
    const inside = lastWhile(lines, first, (text) => /^\s+\S/.test(text));

    return inside === first
      ? null
      : { last: Math.min(inside + 1, lines.count - 1), language: "trace" };
  }

  if (!errorLine.test(start) && !frame.test(start)) {
    return null;
  }

  const message = frame.test(start)
    ? first - 1
    : lastWhile(
        { ...lines, count: Math.min(lines.count, first + mostMessageLines) },
        first,
        (text) => text.trim() !== "" && !frame.test(text),
      );

  const last = lastWhile(lines, message, (text) => frame.test(text) || errorLine.test(text));

  return !frame.test(lines.read(message + 1)) || last === first
    ? null
    : { last, language: "trace" };
};

function isJson(text: string) {
  try {
    JSON.parse(text);

    return text.trim().length > 2;
  } catch {
    return false;
  }
}

const json: Recogniser = (lines, first) => {
  if (!/^\s*(?:\{\s*(?:$|["}])|\[\s*(?:$|[[{"\]]))/.test(lines.read(first))) {
    return null;
  }

  let depth = 0;
  let quoted = false;
  const texts: Array<string> = [];

  for (let index = first; index < lines.count; index++) {
    const text = lines.read(index);
    texts.push(text);

    for (let at = 0; at < text.length; at++) {
      const character = text[at];

      if (quoted) {
        at += character === "\\" ? 1 : 0;
        quoted = character !== '"';
      } else if (character === '"') {
        quoted = true;
      } else if (character === "{" || character === "[") {
        depth++;
      } else if (character === "}" || character === "]") {
        depth--;
      }
    }

    if (quoted) {
      return null;
    }

    if (depth <= 0) {
      return depth === 0 && isJson(texts.join("\n")) ? { last: index, language: "json" } : null;
    }
  }

  return null;
};

const logLine =
  /^\[?(?:\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?|\d{2}:\d{2}:\d{2}(?:[.,]\d+)?)\]?\s/;

export const startsLog = (code: string) => logLine.test(code);

const log: Recogniser = (lines, first) => {
  if (!logLine.test(lines.read(first)) || !logLine.test(lines.read(first + 1))) {
    return null;
  }

  return { last: lastWhile(lines, first, (text) => logLine.test(text)), language: "log" };
};

const statement = /[;{}]\s*$|^\s*[)}\]][)}\],;]*\s*$|=>\s*$|^\s*(?:\/\/|\/\*|\*\/|\* |@\w)/;
const ends = /(?:[;{}]|=>)\s*$/;

const declares =
  /^(?:import|export|const|let|var|async|function|class|interface|type|enum|public|private|static|fn|pub|impl|struct|func|package|#include|using|namespace)\b/;

const indented = /^(?:\t| {2,})\S/;
const listItem = /^\s*(?:[-*+•]|\d+[.)])\s/;
const leastEnds = 2;
const codeShare = 0.7;

function lastStatement(texts: ReadonlyArray<string>) {
  const isCode = (text: string) =>
    !listItem.test(text) && (statement.test(text) || indented.test(text) || declares.test(text));

  const last = texts.findLastIndex(isCode);
  const upTo = texts.slice(0, last + 1);

  return isCode(texts[0] ?? "") &&
    upTo.filter((text) => ends.test(text) && isCode(text)).length >= leastEnds &&
    upTo.filter(isCode).length >= upTo.length * codeShare
    ? last
    : null;
}

const statements: Recogniser = (lines, first) => {
  let last: number | null = null;
  let start = first;

  for (;;) {
    const texts: Array<string> = [];

    for (let index = start; index < lines.count && lines.read(index).trim() !== ""; index++) {
      texts.push(lines.read(index));
    }

    const found = lastStatement(texts);

    if (found === null) {
      return last === null ? null : { last, language: null };
    }

    last = start + found;

    if (found < texts.length - 1) {
      return { last, language: null };
    }

    start = lastWhile(lines, last, (text) => text.trim() === "") + 1;
  }
};

const anywhere = [diff, trace, json, log];
const leastEffort = 100_000;
const effortPerCharacter = 20;

export function pastedCodeFinder(source: ReadonlyArray<SourceLine>) {
  let effort =
    leastEffort + source.reduce((sum, { text }) => sum + text.length + 1, 0) * effortPerCharacter;

  const lines: Lines = {
    count: source.length,
    read: (index) => {
      const text = source[index]?.text ?? "";
      effort -= text.length + 1;

      return text;
    },
  };

  return (first: number): PastedCode | null => {
    if (effort < 0 || lines.read(first).trim() === "") {
      return null;
    }

    for (const recognise of anywhere) {
      const found = recognise(lines, first);

      if (found !== null) {
        return found;
      }
    }

    return /(?:^|:)\s*$/.test(lines.read(first - 1)) ? statements(lines, first) : null;
  };
}
