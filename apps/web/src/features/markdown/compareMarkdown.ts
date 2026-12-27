import { Array as Arr, Equal, Option, Predicate } from "effect";

import {
  compareWords,
  evenlySpaced,
  isBlank,
  mostWordPairs,
  wordsIn,
} from "../diff/compareWords.ts";
import { diffLines, pairsToCompare } from "../diff/diffLines.ts";
import { readMarkdown } from "./readMarkdown.ts";
import { footnoteKey } from "./richDirectives.ts";
import { walkMarkdown } from "./walkMarkdown.ts";

import type { Markdown } from "effect/ui/html";

import type { EmojiCodes, Footnote, RichDocument } from "./readMarkdown.ts";

export interface MarkdownSource {
  readonly text: string;
  readonly emoji?: EmojiCodes;
  readonly properties?: ReadonlyArray<{ readonly name: string; readonly value: string }>;
  readonly pictureAt?: (url: string) => string | undefined;
}

export interface ComparedMarkdown extends RichDocument {
  readonly isSame: boolean;
  readonly earlierPictures: ReadonlySet<Markdown.Image>;
}

type Side = "Removed" | "Added";
type Block = Markdown.Block;
type Inline = Markdown.Inline;
type Inlines = ReadonlyArray<Inline>;
type Wrapper = Extract<Inline, { readonly content: Inlines }>;
type Described =
  | Block
  | Inline
  | Markdown.ListItem
  | Markdown.TableRow
  | Markdown.Island["attributes"];
type Leaf = Exclude<Inline, Wrapper>;

interface Word {
  readonly leaf: Leaf | Markdown.InlineIsland;
  readonly within: ReadonlyArray<Wrapper>;
  readonly text: string;
}

interface Merged<Part> {
  readonly parts: ReadonlyArray<{ readonly part: Part; readonly isSame: boolean }>;
  readonly shares: boolean;
}

interface PartKind<Part> {
  readonly merge: (before: Part, after: Part) => Part | null;
  readonly mark: (side: Side, parts: Arr.NonEmptyReadonlyArray<Part>) => ReadonlyArray<Part>;
}

const mostSkippedToPair = 4;
const wordPairsInAll = 40_000_000;
const wordPairsPerTry = 2_000;
const shownAround = 1;

const markInline = (side: Side, content: Inlines): Markdown.InlineIsland => ({
  _tag: "InlineIsland",
  name: side,
  attributes: {},
  content,
});

const markBlocks = (side: Side, blocks: ReadonlyArray<Block>): Markdown.Island => ({
  _tag: "Island",
  name: side,
  attributes: {},
  blocks,
});

const blocksMergedBy = (merge: PartKind<Block>["merge"]): PartKind<Block> => ({
  merge,
  mark: (side, blocks) => [markBlocks(side, blocks)],
});

const isWrapper = (node: Inline): node is Wrapper =>
  "content" in node && node._tag !== "InlineIsland";

const isText = (value: unknown): value is Markdown.Text => Predicate.isTagged(value, "Text");
const isImage = (value: unknown): value is Markdown.Image => Predicate.isTagged(value, "Image");

const wordsOf = (content: Inlines, within: ReadonlyArray<Wrapper> = []): ReadonlyArray<Word> =>
  content.flatMap((node): ReadonlyArray<Word> => {
    if (isWrapper(node)) {
      return wordsOf(node.content, [...within, node]);
    }

    if (node._tag === "Text") {
      return wordsIn(node.value).map((value) => ({
        leaf: { _tag: "Text", value },
        within,
        text: value,
      }));
    }

    const text =
      node._tag === "InlineCode" ? node.value : node._tag === "Image" ? node.alt || node.url : "\n";

    return [{ leaf: node, within, text }];
  });

function contentOf(words: ReadonlyArray<Word>, depth = 0): Inlines {
  if (!Arr.isReadonlyArrayNonEmpty(words)) {
    return [];
  }

  return Arr.groupWith(words, (one, other) => one.within[depth] === other.within[depth]).flatMap(
    (group): Inlines => {
      const wrapper = group[0].within[depth];

      if (wrapper !== undefined) {
        return [{ ...wrapper, content: contentOf(group, depth + 1) }];
      }

      return Arr.groupWith(
        group,
        ({ leaf: one }, { leaf: other }) => one._tag === "Text" && other._tag === "Text",
      ).map(([first, ...rest]) =>
        first.leaf._tag === "Text"
          ? { _tag: "Text", value: [first, ...rest].map(({ text }) => text).join("") }
          : first.leaf,
      );
    },
  );
}

function describing(
  footnotes: ReadonlyArray<Footnote>,
  pictures: ReadonlyMap<Described, string | undefined>,
) {
  const described = new WeakMap<Described, string>();
  const noteOf = (place: unknown) => footnoteKey(footnotes[Number(place)]?.id ?? "");

  return (node: Described) => {
    const known = described.get(node);

    if (known !== undefined) {
      return known;
    }

    const description = JSON.stringify(node, (name, value: unknown) => {
      if (name === "footnote" || name === "definition") {
        return noteOf(value);
      }

      if (isImage(value)) {
        return { ...value, picture: pictures.get(value) };
      }

      return isText(value) ? evenlySpaced(value.value) : name === "link" ? undefined : value;
    });

    described.set(node, description);

    return description;
  };
}

function comparing(describe: (node: Described) => string) {
  let wordPairsLeft = wordPairsInAll;

  const wordKey = ({ leaf, within }: Word) =>
    JSON.stringify([
      within.map((wrapper) => describe({ ...wrapper, content: [] })),
      leaf._tag === "Text" ? evenlySpaced(leaf.value) : describe(leaf),
    ]);

  function mergeInlines(before: Inlines, after: Inlines): Inlines | null {
    const old = wordsOf(before);
    const now = wordsOf(after);
    const keys = { before: old.map(wordKey), after: now.map(wordKey) };
    const pairs = pairsToCompare(keys.before, keys.after);

    if (pairs > mostWordPairs) {
      return null;
    }

    wordPairsLeft -= pairs;

    const changes = compareWords(
      old.map(({ text }) => text),
      now.map(({ text }) => text),
      keys,
    );

    if (changes === null) {
      return null;
    }

    const merged: Array<Inline> = [];
    let same: Array<Word> = [];
    let gap: Array<{ readonly before: Word; readonly after: Word }> = [];
    let removed: Array<Word> = [];
    let added: Array<Word> = [];

    const flush = () => {
      merged.push(...contentOf(same));

      if (removed.length > 0) {
        merged.push(markInline("Removed", contentOf(removed)));
      }

      if (added.length > 0) {
        merged.push(markInline("Added", contentOf(added)));
      }

      [same, removed, added] = [gap.map((space) => space.after), [], []];
      gap = [];
    };

    for (const change of changes) {
      const earlier = change.kind === "added" ? undefined : old[change.before];
      const later = change.kind === "removed" ? undefined : now[change.after];

      if (earlier && later) {
        const isChanging = removed.length + added.length > 0;

        if (isChanging && later.leaf._tag === "Text" && isBlank(later.text)) {
          gap.push({ before: earlier, after: later });
        } else {
          if (isChanging) {
            flush();
          }

          same.push(later);
        }
      } else {
        removed.push(...gap.map(({ before: space }) => space), ...(earlier ? [earlier] : []));
        added.push(...gap.map(({ after: space }) => space), ...(later ? [later] : []));
        gap = [];
      }
    }

    flush();

    return [...merged, ...contentOf(same)];
  }

  function mergeParts<Part extends Described>(
    before: ReadonlyArray<Part>,
    after: ReadonlyArray<Part>,
    { merge, mark }: PartKind<Part>,
  ): Merged<Part> {
    const parts: Array<{ part: Part; isSame: boolean }> = [];
    let shares = false;
    let removed: Array<Part> = [];
    let added: Array<Part> = [];

    const pushMarked = (side: Side, marked: ReadonlyArray<Part>) => {
      if (Arr.isReadonlyArrayNonEmpty(marked)) {
        parts.push(...mark(side, marked).map((part) => ({ part, isSame: false })));
      }
    };

    const flush = () => {
      let next = 0;
      let unpaired: Array<Part> = [];

      for (const part of added) {
        const nearby = wordPairsLeft > 0 ? removed.slice(next, next + mostSkippedToPair + 1) : [];
        wordPairsLeft -= nearby.length * wordPairsPerTry;

        const pair = Arr.findFirst(nearby, (other, skipped) =>
          Option.map(Option.fromNullOr(merge(other, part)), (merged) => ({ merged, skipped })),
        );

        if (Option.isNone(pair)) {
          unpaired.push(part);
          continue;
        }

        const { merged, skipped } = pair.value;
        pushMarked("Removed", nearby.slice(0, skipped));
        pushMarked("Added", unpaired);
        parts.push({ part: merged, isSame: false });
        shares = true;
        unpaired = [];
        next += skipped + 1;
      }

      pushMarked("Removed", removed.slice(next));
      pushMarked("Added", unpaired);
      removed = [];
      added = [];
    };

    for (const change of diffLines(before.map(describe), after.map(describe))) {
      const part = change.kind === "removed" ? before[change.before] : after[change.after];

      if (part === undefined) {
        continue;
      }

      if (change.kind === "same") {
        flush();
        parts.push({ part, isSame: true });
        shares = true;
      } else {
        (change.kind === "removed" ? removed : added).push(part);
      }
    }

    flush();

    return { parts, shares };
  }

  function sharedParts<Part extends Described>(
    before: ReadonlyArray<Part>,
    after: ReadonlyArray<Part>,
    kind: PartKind<Part>,
  ) {
    const { parts, shares } = mergeParts(before, after, kind);

    return shares ? parts.map(({ part }) => part) : null;
  }

  const listItems = (blocks: PartKind<Block>): PartKind<Markdown.ListItem> => ({
    merge: (before, after) => {
      const inside = Equal.equals(before.checked, after.checked)
        ? sharedParts(before.blocks, after.blocks, blocks)
        : null;

      return inside && { ...after, blocks: inside };
    },
    mark: (side, items) =>
      items.map((item) => ({ ...item, blocks: [markBlocks(side, item.blocks)] })),
  });

  const markCell = (side: Side, cell: Markdown.TableCell): Markdown.TableCell => ({
    ...cell,
    content: cell.content.length === 0 ? [] : [markInline(side, cell.content)],
  });

  const tableRows: PartKind<Markdown.TableRow> = {
    merge: (before, after) => {
      const merged = Arr.zipWith(before.cells, after.cells, (old, now) => ({
        old,
        now,
        content: mergeInlines(old.content, now.content),
      }));

      return merged.some(({ content }) => content !== null && content.length > 0)
        ? {
            ...after,
            cells: merged.map(({ old, now, content }) => ({
              ...now,
              content: content ?? [
                ...markCell("Removed", old).content,
                ...markCell("Added", now).content,
              ],
            })),
          }
        : null;
    },
    mark: (side, rows) =>
      rows.map((row) => ({ ...row, cells: row.cells.map((cell) => markCell(side, cell)) })),
  };

  function mergeBlock(before: Block, after: Block): Block | null {
    const blocks = blocksMergedBy(mergeBlock);

    if (before._tag === "Heading" && after._tag === "Heading" && before.level === after.level) {
      const content = mergeInlines(before.content, after.content);

      return content && { ...after, content };
    }

    if (before._tag === "Paragraph" && after._tag === "Paragraph") {
      const content = mergeInlines(before.content, after.content);

      return content && { ...after, content };
    }

    if (
      before._tag === "CodeBlock" &&
      after._tag === "CodeBlock" &&
      before.value !== after.value &&
      Equal.equals(before.language, after.language)
    ) {
      return {
        _tag: "Island",
        name: "ChangedCode",
        attributes: { before: before.value, after: after.value },
        blocks: [],
      };
    }

    if (
      before._tag === "List" &&
      after._tag === "List" &&
      before.isOrdered === after.isOrdered &&
      Equal.equals(before.startNumber, after.startNumber)
    ) {
      const items = sharedParts(before.items, after.items, listItems(blocks));

      return items && Arr.isReadonlyArrayNonEmpty(items) ? { ...after, items } : null;
    }

    if (before._tag === "Blockquote" && after._tag === "Blockquote") {
      const inside = sharedParts(before.blocks, after.blocks, blocks);

      return inside && { ...after, blocks: inside };
    }

    if (
      before._tag === "Table" &&
      after._tag === "Table" &&
      Equal.equals(before.alignments, after.alignments)
    ) {
      const headerRow = tableRows.merge(before.headerRow, after.headerRow);

      return (
        headerRow && {
          ...after,
          headerRow,
          bodyRows: mergeParts(before.bodyRows, after.bodyRows, tableRows).parts.map(
            ({ part }) => part,
          ),
        }
      );
    }

    if (before._tag !== "Island" || after._tag !== "Island" || before.name !== after.name) {
      return null;
    }

    if (after.name === "Section") {
      const inside = sharedParts(before.blocks, after.blocks, blocks);
      const [summary] = inside ?? [];

      return inside && summary?._tag === "Island" && summary.name === "Summary"
        ? { ...after, attributes: { ...after.attributes, open: "yes" }, blocks: inside }
        : null;
    }

    const inside =
      describe(before.attributes) === describe(after.attributes)
        ? sharedParts(before.blocks, after.blocks, blocks)
        : null;

    return inside && { ...after, blocks: inside };
  }

  return (before: ReadonlyArray<Block>, after: ReadonlyArray<Block>) =>
    mergeParts(before, after, blocksMergedBy(mergeBlock)).parts;
}

const folded = (blocks: ReadonlyArray<Block>): ReadonlyArray<Block> =>
  blocks.length < 2
    ? blocks
    : [{ _tag: "Island", name: "Unchanged", attributes: { count: String(blocks.length) }, blocks }];

function foldUnchanged(parts: Merged<Block>["parts"]): ReadonlyArray<Block> {
  if (!Arr.isReadonlyArrayNonEmpty(parts)) {
    return [];
  }

  const runs = Arr.groupWith(parts, (one, other) => one.isSame === other.isSame);

  return runs.flatMap((run, index) => {
    const blocks = run.map(({ part }) => part);

    if (!run[0].isSame) {
      return blocks;
    }

    const head = index === 0 ? 0 : shownAround;
    const tail = blocks.length - (index === runs.length - 1 ? 0 : shownAround);

    return tail <= head
      ? blocks
      : [...blocks.slice(0, head), ...folded(blocks.slice(head, tail)), ...blocks.slice(tail)];
  });
}

function picturesIn({ blocks }: Markdown.Document, { pictureAt }: MarkdownSource) {
  const pictures = new Map<Markdown.Image, string | undefined>();

  for (const node of walkMarkdown(blocks)) {
    if (node._tag === "Image") {
      pictures.set(node, pictureAt?.(node.url));
    }
  }

  return pictures;
}

function linkedAsDrawn(blocks: ReadonlyArray<Block>, footnotes: ReadonlyArray<Footnote>) {
  const notes = new Set<number>();
  const links = footnotes.map(() => 0);

  for (const node of walkMarkdown(blocks)) {
    if (node._tag === "Island" && node.name === "Footnote") {
      notes.add(Number(node.attributes.definition));
    } else if (node._tag === "InlineIsland" && node.name === "FootnoteLink") {
      const place = Number(node.attributes.footnote);
      links[place] = (links[place] ?? 0) + 1;
    }
  }

  return footnotes.map((footnote, place) => ({
    ...footnote,
    links: links[place] === footnote.links ? footnote.links : 0,
    ...(!notes.has(place) && {
      noteAt: footnotes.findIndex(({ id }) => footnoteKey(id) === footnoteKey(footnote.id)),
    }),
  }));
}

function propertyTable({ properties }: MarkdownSource): ReadonlyArray<Block> {
  if (!properties?.length) {
    return [];
  }

  const lines = (text: string) =>
    text
      .split("\n")
      .flatMap<Inline>((value, index) =>
        index === 0 ? [{ _tag: "Text", value }] : [{ _tag: "HardBreak" }, { _tag: "Text", value }],
      );

  const row = (name: string, value: string): Markdown.TableRow => ({
    _tag: "TableRow",
    cells: [name, value].map((text) => ({
      _tag: "TableCell",
      content: lines(text),
    })),
  });

  return [
    {
      _tag: "Table",
      alignments: ["None", "None"],
      headerRow: row("Property", "Value"),
      bodyRows: properties.map(({ name, value }) => row(name, value)),
    },
  ];
}

export function compareMarkdown(before: MarkdownSource, after: MarkdownSource): ComparedMarkdown {
  const later = readMarkdown(after.text, after.emoji);
  const earlier = readMarkdown(before.text, before.emoji, later.footnotes.length);
  const footnotes = [...later.footnotes, ...earlier.footnotes];
  const earlierPictures = picturesIn(earlier.document, before);
  const pictures = new Map([...earlierPictures, ...picturesIn(later.document, after)]);

  const compare = comparing(describing(footnotes, pictures));
  const properties = propertyTable(after);

  const parts = [
    ...compare(propertyTable(before), properties),
    ...compare(earlier.document.blocks, later.document.blocks),
  ];

  const isSame = parts.every((part) => part.isSame);
  const blocks = isSame ? [...properties, ...later.document.blocks] : foldUnchanged(parts);

  return {
    document: { blocks },
    footnotes: linkedAsDrawn(blocks, footnotes),
    isSame,
    earlierPictures: new Set(earlierPictures.keys()),
  };
}
