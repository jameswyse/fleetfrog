import { findFences, type Fence } from "./fences.ts";
import { pastedCodeFinder } from "./pastedCode.ts";
import {
  isBlank,
  sourceLines,
  wordFinder,
  type SourceLine,
  type SourceRange,
} from "./sourceLines.ts";
import { findTagPairs, mayBeField, type TagPair } from "./tagPairs.ts";

export type PromptPart =
  | (SourceRange & { readonly kind: "text" })
  | (SourceRange & {
      readonly kind: "code";
      readonly body: SourceRange;
      readonly language: string | null;
      readonly info: SourceRange | null;
    })
  | (SourceRange & {
      readonly kind: "tagged";
      readonly name: string;
      readonly attributes: string;
      readonly body: SourceRange;
      readonly parts: ReadonlyArray<PromptPart>;
    });

export type TaggedPart = Extract<PromptPart, { kind: "tagged" }>;

const deepest = 8;

function firstLineAt(lines: ReadonlyArray<SourceLine>, position: number) {
  let low = 0;
  let high = lines.length;

  while (low < high) {
    const middle = (low + high) >> 1;

    if ((lines[middle]?.to ?? position) < position) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }

  return low;
}

export function promptParts(
  source: string,
  { cut }: { readonly cut: boolean },
): ReadonlyArray<PromptPart> {
  const lines = sourceLines(source);
  const fences = findFences(lines);
  const nextWord = wordFinder(source);
  const pairs = findTagPairs(lines, fences, { cut, nextWord });
  let nextPair = 0;

  const linesWithin = ({ from, to }: SourceRange) => {
    const first = firstLineAt(lines, from);
    const within: Array<SourceLine & { readonly fence: Fence | undefined }> = [];

    for (let index = first; index < lines.length; index++) {
      const line = lines[index];

      if (line === undefined || line.from > to || (line.from === to && from !== to)) {
        break;
      }

      const start = Math.max(line.from, from);
      const end = Math.min(line.to, to);

      within.push({
        from: start,
        to: end,
        text: source.slice(start, end).replace(/\r$/, ""),
        fence: start === line.from ? fences.get(index) : undefined,
      });
    }

    return { first, within };
  };

  const untagged = (range: SourceRange) => {
    const { first, within } = linesWithin(range);
    const pastedCodeAt = pastedCodeFinder(within);
    const parts: Array<PromptPart> = [];
    let textFrom = 0;

    const addText = (end: number) => {
      const written = within.slice(textFrom, end);
      const start = written.find((line) => !isBlank(line));
      const last = written.findLast((line) => !isBlank(line));

      if (start !== undefined && last !== undefined) {
        parts.push({ kind: "text", from: start.from, to: last.from + last.text.trimEnd().length });
      }
    };

    for (let index = 0; index < within.length; index++) {
      const opening = within[index];

      if (opening === undefined) {
        break;
      }

      const { fence } = opening;

      if (fence !== undefined) {
        const closes = fence.closed && fence.last - first < within.length;
        const last = closes ? fence.last - first : within.length;
        const inside = within.slice(index + 1, last);
        const from = inside[0]?.from ?? opening.to;
        const infoFrom = opening.from + opening.text.indexOf(fence.info);

        addText(index);

        parts.push({
          kind: "code",
          from: opening.from,
          to: (closes ? within[last] : within.at(-1))?.to ?? opening.to,
          body: { from, to: inside.at(-1)?.to ?? from },
          language: fence.info.split(/[\s{:,]/, 1)[0] || null,
          info: fence.info === "" ? null : { from: infoFrom, to: infoFrom + fence.info.length },
        });

        index = last;
        textFrom = last + 1;
        continue;
      }

      const pasted = pastedCodeAt(index);

      if (pasted !== null) {
        const body = { from: opening.from, to: within[pasted.last]?.to ?? opening.to };

        addText(index);
        parts.push({ kind: "code", ...body, body, language: pasted.language, info: null });
        index = pasted.last;
        textFrom = index + 1;
      }
    }

    addText(within.length);

    return parts;
  };

  const standsAlone = (pair: TagPair, cursor: number, end: number) => {
    const { open, close, firstLine, lastLine, markup } = pair;
    const line = lines[firstLine];
    const lineStart = Math.max(line?.from ?? 0, cursor);
    const lineEnd = line?.to ?? end;
    const startsLine = nextWord(lineStart) >= open.from;

    if (firstLine !== lastLine) {
      const endsLine = nextWord(open.to) >= lineEnd;

      return startsLine || (endsLine && !markup);
    }

    const after = nextWord(close.to);

    return startsLine && (after >= Math.min(lineEnd, end) || source[after] === "<");
  };

  const partsOf = (range: SourceRange, depth: number): ReadonlyArray<PromptPart> => {
    const parts: Array<PromptPart> = [];
    let cursor = range.from;

    for (;;) {
      const pair = pairs[nextPair];

      if (pair === undefined || pair.open.from >= range.to) {
        break;
      }

      nextPair++;

      if (pair.open.from < cursor || !standsAlone(pair, cursor, range.to)) {
        continue;
      }

      const whole = { from: pair.open.from, to: pair.close.to };

      if (pair.markup && !(depth > 0 && mayBeField(pair))) {
        parts.push(...untagged({ from: cursor, to: whole.from }));
        parts.push({ kind: "code", ...whole, body: whole, language: "html", info: null });
      } else if (depth === deepest) {
        continue;
      } else {
        const body = { from: pair.open.to, to: pair.close.from };

        parts.push(...untagged({ from: cursor, to: whole.from }));

        parts.push({
          kind: "tagged",
          ...whole,
          name: pair.name,
          attributes: pair.attributes,
          body,
          parts: partsOf(body, depth + 1),
        });
      }

      cursor = whole.to;
    }

    return [...parts, ...untagged({ from: cursor, to: range.to })];
  };

  return partsOf({ from: 0, to: source.length }, 0);
}
