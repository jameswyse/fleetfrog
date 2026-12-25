import { Schema } from "effect";

export const richIslands = {
  Section: Schema.Struct({ open: Schema.optionalKey(Schema.String) }),
  Summary: Schema.Struct({}),
  Footnote: Schema.Struct({ definition: Schema.String }),
};

type TagKind = "section" | "sectionEnd" | "summary" | "summaryEnd";

interface Piece {
  readonly text: string;
  readonly tag: TagKind | null;
}

interface TaggedLine {
  readonly prefix: string;
  readonly continuation: string;
  readonly quotes: number;
  readonly pieces: ReadonlyArray<Piece>;
}

interface Section {
  readonly opening: Piece;
  readonly line: TaggedLine;
  readonly depth: number;
  readonly summary: Array<Piece>;
}

interface FootnoteDefinition {
  readonly id: string;
  readonly end: number;
  readonly body: ReadonlyArray<string>;
}

const longestTaggedLine = 10_000;
const deepestSection = 20;
const longestFence = 100;

const containers = /^(?:[ \t]*(?:>|(?:[-*+]|\d{1,9}[.)])(?=[ \t])))*[ \t]*/;
const tagAtAnEnd = /^<\/?(?:details|summary)(?:\s[^<>]*)?>|<\/(?:details|summary)\s*>\s*$/i;
const codeOrTag = /(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)|<(\/?)(details|summary)(?:\s[^<>]*)?>/gi;
const opensSection = /\sopen(?:[\s=/>])/i;
const definitionLine = /^ {0,3}\[\^([^[\]\s]+)\]:[ \t]*(.*)$/s;
const startsBlock = /^ {0,3}(?:#{1,6}[ \t]|>|[-*+][ \t]|\d{1,9}[.)][ \t]|```|~~~|\||:::|<)/;

export const footnoteKey = (id: string) => id.toLowerCase();

const isBlank = (line: string | undefined) => line !== undefined && line.trim() === "";

function tagKind(slash: string, name: string): TagKind {
  const names = name.toLowerCase() === "summary" ? "summary" : "section";

  return slash === "" ? names : `${names}End`;
}

function piecesOf(text: string) {
  const pieces: Array<Piece> = [];
  let end = 0;

  for (const { index, 0: found, 2: slash = "", 3: name } of text.matchAll(codeOrTag)) {
    if (name !== undefined) {
      pieces.push({ text: text.slice(end, index), tag: null });
      pieces.push({ text: found, tag: tagKind(slash, name) });
      end = index + found.length;
    }
  }

  return [...pieces, { text: text.slice(end), tag: null }];
}

function taggedLine(source: string): TaggedLine | null {
  if (source.length > longestTaggedLine) {
    return null;
  }

  const prefix = containers.exec(source)?.[0] ?? "";
  const text = source.slice(prefix.length);

  return tagAtAnEnd.test(text)
    ? {
        prefix,
        continuation: prefix.replace(/[^>\t]/g, " "),
        quotes: prefix.split(">").length - 1,
        pieces: piecesOf(text),
      }
    : null;
}

function pairTags(lines: Iterable<TaggedLine>) {
  const open: Array<Section> = [];
  const paired = new Map<Piece, Section>();

  for (const line of lines) {
    while ((open.at(-1)?.line.quotes ?? 0) > line.quotes) {
      open.pop();
    }

    for (const piece of line.pieces) {
      const innermost = open.at(-1);

      if (piece.tag === "section") {
        open.push({ opening: piece, line, depth: open.length, summary: [] });
      } else if (innermost !== undefined && innermost.line.quotes === line.quotes) {
        if (piece.tag === "summary" || piece.tag === "summaryEnd") {
          if (innermost.summary.length === (piece.tag === "summary" ? 0 : 1)) {
            innermost.summary.push(piece);
          }
        } else if (piece.tag === "sectionEnd") {
          open.pop();

          if (innermost.depth < deepestSection) {
            const summary = innermost.summary.length === 2 ? innermost.summary : [];

            for (const part of [innermost.opening, ...summary, piece]) {
              paired.set(part, innermost);
            }
          }
        }
      }
    }
  }

  return paired;
}

function footnoteAt(
  lines: ReadonlyArray<string>,
  start: number,
  endsBefore: (index: number) => boolean,
): FootnoteDefinition | null {
  const [, id, first] = definitionLine.exec(lines[start] ?? "") ?? [];

  if (id === undefined || first === undefined) {
    return null;
  }

  const body = [first];
  let end = start + 1;

  for (let next = end; next < lines.length && !endsBefore(next); next += 1) {
    const line = lines[next] ?? "";
    const isIndented = /^(?: {4}|\t)/.test(line);

    if (!isBlank(line)) {
      if (!isIndented && (isBlank(lines[next - 1]) || startsBlock.test(line))) {
        break;
      }

      end = next + 1;
    }

    body.push(line.replace(/^(?: {1,4}|\t)/, ""));
  }

  return { id, end, body: body.slice(0, end - start) };
}

function sectionLines(
  { prefix, continuation, pieces }: TaggedLine,
  paired: ReadonlyMap<Piece, Section>,
  fence: (depth: number) => string,
) {
  const lines: Array<string> = [];
  let words = "";
  let start = prefix;

  const flush = () => {
    if (words.trim() !== "") {
      lines.push(start + words.trim());
      start = continuation;
    }

    words = "";
  };

  for (const piece of pieces) {
    const section = paired.get(piece);

    if (section === undefined) {
      words += piece.text;
      continue;
    }

    flush();

    const { depth, line, opening } = section;

    switch (piece.tag) {
      case "section":
        lines.push(
          `${start}${fence(depth)}Section${opensSection.test(opening.text) ? '{open="yes"}' : ""}`,
        );
        break;
      case "sectionEnd":
        lines.push(line.continuation + fence(depth));
        break;
      case "summary":
        lines.push(`${line.continuation}${fence(deepestSection)}Summary`);
        break;
      case "summaryEnd":
        lines.push(line.continuation + fence(deepestSection));
        break;
      case null:
    }

    start = piece.tag === "sectionEnd" ? continuation : line.continuation;
  }

  flush();

  return lines;
}

export function withRichDirectives(source: string, unsupportedLines: ReadonlySet<number>) {
  const lines = source.split(/\r\n|\n|\r/);
  const isUnsupported = (index: number) => unsupportedLines.has(index + 1);

  const longestColons = Array.from(source.matchAll(/:{3,}/g)).reduce(
    (longest, [colons]) => Math.max(longest, colons.length),
    2,
  );

  if (longestColons > longestFence) {
    return null;
  }

  const fence = (depth: number) => ":".repeat(longestColons + 1 + deepestSection - depth);
  const tagged = new Map<number, TaggedLine>();
  const footnotes = new Map<number, FootnoteDefinition>();
  const ids = new Set<string>();

  const isDefinition = (index: number) =>
    isUnsupported(index) && definitionLine.test(lines[index] ?? "");

  for (let index = 0; index < lines.length; index += 1) {
    if (isUnsupported(index)) {
      const line = lines[index] ?? "";
      const tags = taggedLine(line);

      if (tags !== null) {
        tagged.set(index, tags);
      } else {
        const footnote = footnoteAt(
          lines,
          index,
          (next) => isDefinition(next) || taggedLine(lines[next] ?? "") !== null,
        );

        if (footnote !== null && !ids.has(footnoteKey(footnote.id))) {
          ids.add(footnoteKey(footnote.id));
          footnotes.set(index, footnote);
          index = footnote.end - 1;
        }
      }
    }
  }

  const paired = pairTags(tagged.values());

  if (paired.size === 0 && footnotes.size === 0) {
    return null;
  }

  const definitions: Array<string> = [];
  const written: Array<ReadonlyArray<string>> = [];

  for (let index = 0; index < lines.length; index += 1) {
    const tags = tagged.get(index);
    const footnote = footnotes.get(index);

    if (footnote !== undefined) {
      const definition = definitions.push(footnote.id) - 1;

      written.push(
        [`${fence(deepestSection)}Footnote{definition="${definition}"}`],
        footnote.body,
        [fence(deepestSection)],
      );
      index = footnote.end - 1;
    } else if (tags?.pieces.some((piece) => paired.has(piece))) {
      written.push(sectionLines(tags, paired, fence));
    } else {
      written.push([lines[index] ?? ""]);
    }
  }

  return {
    source: written.flat().join("\n"),
    footnotes: definitions,
    islands:
      Array.from(paired.keys()).filter(({ tag }) => tag === "section" || tag === "summary").length +
      definitions.length,
  };
}
