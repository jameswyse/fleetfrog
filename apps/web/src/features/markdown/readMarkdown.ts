import { Array as Arr, Option, Schema } from "effect";
import { MarkdownParser } from "effect/ui/html";

import { equationMarker, mostExpressions, separateEquations } from "./equations.ts";
import { footnoteKey, richIslands, withRichDirectives } from "./richDirectives.ts";
import { isWebAddress } from "./webAddress.ts";

import type { Markdown } from "effect/ui/html";

const AlertKind = Schema.Literals(["note", "tip", "important", "warning", "caution"]);
export type AlertKind = typeof AlertKind.Type;

export const isAlertKind = Schema.is(AlertKind);

export interface Footnote {
  readonly id: string;
  readonly number: number;
  readonly links: number;
  readonly noteAt?: number;
}

export type EmojiCodes = Readonly<Record<string, string>>;

const noEmoji: EmojiCodes = {};

const alertMarker = /^\[!(note|tip|important|warning|caution)\][ \t]*(?:\n|$)/i;
const footnoteOrEmoji = /\[\^([^[\]\s]+)\]|(?<![\p{L}\p{N}_]):([+\w-]+):(?![\p{L}\p{N}_])/gu;

const text = (value: string): Markdown.Text => ({ _tag: "Text", value });

const island = (
  name: "Alert" | "Section" | "Summary",
  attributes: Markdown.Island["attributes"],
  blocks: ReadonlyArray<Markdown.Block>,
): Markdown.Island => ({ _tag: "Island", name, attributes, blocks });

const isSummary = (block: Markdown.Block | undefined): block is Markdown.Island =>
  block?._tag === "Island" && block.name === "Summary";

function alertIn({ blocks: [first, ...rest] }: Markdown.Blockquote) {
  const [opening, ...others] = first?._tag === "Paragraph" ? first.content : [];
  const found = opening?._tag === "Text" ? alertMarker.exec(opening.value) : null;

  if (opening?._tag !== "Text" || found === null) {
    return null;
  }

  const [marker, kind = ""] = found;
  const [next, ...afterBreak] = others;
  const endsLine = marker.endsWith("\n");

  if (!endsLine && next !== undefined && next._tag !== "HardBreak") {
    return null;
  }

  const content = endsLine ? [text(opening.value.slice(marker.length)), ...others] : afterBreak;

  const blocks: ReadonlyArray<Markdown.Block> =
    content.length === 0 ? rest : [{ _tag: "Paragraph", content }, ...rest];

  return blocks.length === 0 ? null : { kind: kind.toLowerCase(), blocks };
}

function enriched(
  document: Markdown.Document,
  footnoteIds: ReadonlyArray<string>,
  equations: ReadonlyMap<string, string>,
  { emoji, firstFootnote }: { readonly emoji: EmojiCodes; readonly firstFootnote: number },
) {
  const footnotes = footnoteIds.map((id) => ({ id, number: 0, links: 0 }));
  const positions = new Map(footnoteIds.map((id, position) => [footnoteKey(id), position]));
  let numbered = 0;
  let islands = 0;
  const used = new Map<string, string>();

  function footnoteLink(id: string): Markdown.Inline | undefined {
    const position = positions.get(footnoteKey(id));
    const footnote = position === undefined ? undefined : footnotes[position];

    if (position === undefined || footnote === undefined) {
      return undefined;
    }

    if (footnote.number === 0) {
      numbered += 1;
      footnote.number = numbered;
    }

    footnote.links += 1;

    return {
      _tag: "InlineIsland",
      name: "FootnoteLink",
      attributes: { footnote: String(firstFootnote + position), link: String(footnote.links) },
      content: [],
    };
  }

  function textNodes(value: string, inLink: boolean): ReadonlyArray<Markdown.Inline> {
    const nodes: Array<Markdown.Inline> = [];
    let end = 0;

    for (const { index, 0: found, 1: id, 2: code } of value.matchAll(footnoteOrEmoji)) {
      const character = code !== undefined && Object.hasOwn(emoji, code) ? emoji[code] : undefined;

      const node =
        character !== undefined
          ? text(character)
          : id !== undefined && !inLink
            ? footnoteLink(id)
            : undefined;

      if (node !== undefined) {
        nodes.push(text(value.slice(end, index)), node);
        end = index + found.length;
      }
    }

    return end === 0 ? [text(value)] : [...nodes, text(value.slice(end))];
  }

  function readText(value: string, inLink: boolean) {
    if (inLink || equations.size === 0 || !value.includes("\uE000")) {
      return textNodes(value, inLink);
    }

    const nodes: Markdown.Inline[] = [];
    let end = 0;

    for (const { index, 0: marker } of value.matchAll(equationMarker)) {
      const source = equations.get(marker);

      if (source === undefined || used.size >= mostExpressions) {
        continue;
      }

      used.set(marker, source);
      nodes.push(...textNodes(value.slice(end, index), inLink), {
        _tag: "InlineIsland",
        name: "Equation",
        attributes: { source },
        content: [text(source)],
      });
      end = index + marker.length;
    }

    return [...nodes, ...textNodes(value.slice(end), inLink)];
  }

  const readInlines = (
    content: ReadonlyArray<Markdown.Inline>,
    inLink = false,
  ): ReadonlyArray<Markdown.Inline> =>
    content.flatMap((node): Markdown.Inline | ReadonlyArray<Markdown.Inline> => {
      switch (node._tag) {
        case "Text":
          return readText(node.value, inLink);
        case "Emphasis":
        case "Strong":
        case "Strikethrough":
          return { ...node, content: readInlines(node.content, inLink) };
        case "Link":
          return { ...node, content: readInlines(node.content, true) };
        case "Image":
          return inLink || !isWebAddress(node.url)
            ? node
            : { _tag: "Link", url: node.url, title: Option.none(), content: [node] };
        case "InlineCode":
        case "HardBreak":
        case "InlineIsland":
          return node;

        default: {
          const _exhaustive: never = node;

          return _exhaustive;
        }
      }
    });

  const readCells = ({ cells }: Markdown.TableRow): Markdown.TableRow => ({
    _tag: "TableRow",
    cells: cells.map((cell) => ({ ...cell, content: readInlines(cell.content) })),
  });

  function readBlocks(blocks: ReadonlyArray<Markdown.Block>): ReadonlyArray<Markdown.Block> {
    return blocks.flatMap((node): Markdown.Block | ReadonlyArray<Markdown.Block> => {
      switch (node._tag) {
        case "Heading":
        case "Paragraph":
          return { ...node, content: readInlines(node.content) };
        case "List":
          return {
            ...node,
            items: Arr.map(node.items, (item) => ({ ...item, blocks: readBlocks(item.blocks) })),
          };

        case "Blockquote": {
          const alert = alertIn(node);

          return alert === null
            ? { ...node, blocks: readBlocks(node.blocks) }
            : island("Alert", { kind: alert.kind }, readBlocks(alert.blocks));
        }

        case "Table":
          return {
            ...node,
            headerRow: readCells(node.headerRow),
            bodyRows: node.bodyRows.map(readCells),
          };

        case "Island": {
          const [first, ...rest] = node.blocks;
          islands += 1;

          if (node.name === "Footnote") {
            const definition = String(firstFootnote + Number(node.attributes.definition));

            return { ...node, attributes: { definition }, blocks: readBlocks(node.blocks) };
          }

          if (node.name !== "Section") {
            return readBlocks(node.blocks);
          }

          const summary = isSummary(first) ? readBlocks([first]) : [];
          const body = readBlocks(isSummary(first) ? rest : node.blocks);

          return island("Section", node.attributes, [island("Summary", {}, summary), ...body]);
        }

        case "CodeBlock":
        case "ThematicBreak":
          return node;

        default: {
          const _exhaustive: never = node;

          return _exhaustive;
        }
      }
    });
  }

  const blocks = readBlocks(document.blocks);

  for (const footnote of footnotes) {
    if (footnote.number === 0) {
      numbered += 1;
      footnote.number = numbered;
    }
  }

  return { document: { blocks }, footnotes, islands, used };
}

export interface RichDocument {
  readonly document: Markdown.Document;
  readonly footnotes: ReadonlyArray<Footnote>;
}

const mayHoldDirectives = /<details|\[\^/i;
const typesOwnDirective = /::(?:Section|Summary|Footnote)\b/;

function parse(
  source: string,
  equations: ReadonlyMap<string, string>,
  emoji: EmojiCodes,
  firstFootnote: number,
) {
  const plain = MarkdownParser.parseMarkdownLenient(source, { islands: {} });

  if (
    plain.problems.length > 0 &&
    mayHoldDirectives.test(source) &&
    !typesOwnDirective.test(source)
  ) {
    const rich = withRichDirectives(source, new Set(plain.problems.map(({ line }) => line)));

    if (rich !== null) {
      const { document } = MarkdownParser.parseMarkdownLenient(rich.source, {
        islands: richIslands,
      });

      const { islands, ...read } = enriched(document, rich.footnotes, equations, {
        emoji,
        firstFootnote,
      });

      if (islands === rich.islands) {
        return read;
      }
    }
  }

  const { islands: _, ...read } = enriched(plain.document, [], equations, { emoji, firstFootnote });

  return read;
}

export function readMarkdown(source: string, emoji = noEmoji, firstFootnote = 0): RichDocument {
  const masked = separateEquations(source);
  const parsed = parse(masked.source, masked.equations, emoji, firstFootnote);

  if (parsed.used.size === masked.equations.size) {
    return { document: parsed.document, footnotes: parsed.footnotes };
  }

  const kept = masked.source.replace(equationMarker, (marker) =>
    parsed.used.has(marker) ? marker : (masked.equations.get(marker) ?? marker),
  );

  const restored = parse(kept, parsed.used, emoji, firstFootnote);

  const { document, footnotes } =
    restored.used.size === parsed.used.size
      ? restored
      : parse(source, new Map(), emoji, firstFootnote);

  return { document, footnotes };
}
