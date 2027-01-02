import { childNamed, eachElement, type XmlElement } from "./eachElement.ts";
import {
  largestPicture,
  longestLink,
  longestPictureText,
  mostDocumentBlocks,
  mostDocumentPieces,
  mostDocumentText,
  mostNodesInDocumentPiece,
  mostPictureBytes,
  mostPictures,
  mostPicturesTried,
  mostPixels,
  mostPixelsInAll,
  mostTableColumns,
  mostTextInPiece,
} from "./officeLimits.ts";
import {
  mainPart,
  openPackage,
  partsRelatedTo,
  relationshipsOf,
  type OfficePackage,
  type Relationship,
} from "./openPackage.ts";
import { pictureHeader } from "./pictureHeader.ts";
import {
  isOn,
  listPlaceIn,
  marksIn,
  marksOver,
  bodyText,
  outlineIn,
  readLists,
  readStyles,
  valueOf,
  type Lists,
  type Styles,
  type TextMarks,
} from "./wordStyles.ts";

import type { Markdown } from "effect/ui/html";

import type { SavedPicture, SavedWordDocument } from "./savedWordDocument.ts";

type Inline = Markdown.InlineEncoded;
type Block = Markdown.BlockEncoded;

interface ListItem {
  readonly _tag: "ListItem";
  readonly checked: null;
  readonly blocks: Array<Block>;
}

interface Piece {
  readonly inline: Inline;
  readonly marks: number;
  readonly link: string | null;
}

interface Field {
  code: string;
  link: string | null;
  showsResult: boolean;
}

interface Reading {
  readonly notes: Array<string>;
  readonly styles: Styles;
  readonly lists: Lists;
  readonly fields: Array<Field>;
  readonly counts: Map<string, Array<number>>;
  readonly boxes: Array<XmlElement>;
  readonly left: { blocks: number; pieces: number; text: number };
  links: ReadonlyMap<string, Relationship>;
  pictureOf: PictureOf;
  lastLink: string | null;
  partial: boolean;
  cut: boolean;
}

interface Drawn {
  alt: string;
  width: number | undefined;
  height: number | undefined;
}

type PictureOf = (relationship: string | undefined, drawn: Drawn) => string | null;

const noteParts = [
  ["footnotes", "w:footnote"],
  ["endnotes", "w:endnote"],
] as const;

const noteKinds = new Map([
  ["w:footnoteReference", "w:footnote"],
  ["w:endnoteReference", "w:endnote"],
]);

const mostNotes = 500;
const bold = 1;
const italic = 2;
const struck = 4;

const wrappers = [
  [bold, "Strong"],
  [italic, "Emphasis"],
  [struck, "Strikethrough"],
] as const;

const unread = new Set([
  "w:rFonts",
  "w:sz",
  "w:szCs",
  "w:lang",
  "w:color",
  "w:spacing",
  "w:ind",
  "w:jc",
  "w:tabs",
  "w:pBdr",
  "w:shd",
  "w:tblGrid",
  "w:tblBorders",
  "w:tcBorders",
  "w:tcW",
  "w:tblW",
  "w:sectPr",
  "w:proofErr",
  "w:bookmarkStart",
  "w:bookmarkEnd",
  "w:lastRenderedPageBreak",
  "w:rPrChange",
  "w:pPrChange",
  "w:tblPrChange",
  "w:tcPrChange",
  "w:trPrChange",
  "w:sdtPr",
  "w:sdtEndPr",
  "w:delText",
  "w:delInstrText",
]);

const reads = { unread, longestText: mostTextInPiece, mostNodes: mostNodesInDocumentPiece };

function chosenIn(alternatives: XmlElement) {
  const written = alternatives.children.find(
    ({ name, children }) => name === "mc:Choice" && children.length > 0,
  );

  return (written ?? childNamed(alternatives, "mc:Fallback"))?.children ?? [];
}

function* unwrapped(elements: Iterable<XmlElement>): Generator<XmlElement> {
  for (const element of elements) {
    switch (element.name) {
      case "w:del":
      case "w:moveFrom":
        break;
      case "w:ins":
      case "w:moveTo":
      case "w:customXml":
      case "w:sdtContent":
      case "w:smartTag":
      case "w:bdo":
      case "w:dir":
        yield* unwrapped(element.children);
        break;
      case "w:sdt":
        yield* unwrapped(element.children.filter(({ name }) => name === "w:sdtContent"));
        break;
      case "mc:AlternateContent":
        yield* unwrapped(chosenIn(element));
        break;
      default:
        yield element;
    }
  }
}

function runsOf<Key>(pieces: ReadonlyArray<Piece>, keyOf: (piece: Piece) => Key) {
  const runs: Array<{ readonly key: Key; readonly pieces: Array<Piece> }> = [];

  for (const piece of pieces) {
    const key = keyOf(piece);
    const last = runs.at(-1);

    if (last !== undefined && last.key === key) {
      last.pieces.push(piece);
    } else {
      runs.push({ key, pieces: [piece] });
    }
  }

  return runs;
}

function joined(pieces: ReadonlyArray<Piece>) {
  const inlines: Array<Inline> = [];

  for (const { inline } of pieces) {
    const last = inlines.at(-1);

    if (inline._tag === "Text" && last?._tag === "Text") {
      inlines[inlines.length - 1] = { _tag: "Text", value: last.value + inline.value };
    } else {
      inlines.push(inline);
    }
  }

  return inlines;
}

function marked(pieces: ReadonlyArray<Piece>, from = 0): Array<Inline> {
  const wrapper = wrappers[from];

  if (wrapper === undefined) {
    return joined(pieces);
  }

  const [mark, tag] = wrapper;

  return runsOf(pieces, ({ marks }) => (marks & mark) !== 0).flatMap(({ key, pieces: within }) => {
    const content = marked(within, from + 1);

    return key ? [{ _tag: tag, content }] : content;
  });
}

const inlinesOf = (pieces: ReadonlyArray<Piece>) =>
  runsOf(pieces, ({ link }) => link).flatMap(({ key, pieces: within }): Array<Inline> => {
    const content = marked(within);

    return key === null ? content : [{ _tag: "Link", url: key, title: null, content }];
  });

const followed = /^(?:https?:\/\/|mailto:)\S+$/u;

const linkTo = (address: string | undefined) =>
  address !== undefined &&
  address.length <= longestLink &&
  followed.test(address.trim().toLowerCase())
    ? address.trim()
    : null;

const fieldLink = /^\s*HYPERLINK\s+"([^"]*)"/iu;
const linkInField = (code: string) => linkTo(fieldLink.exec(code)?.[1]);
const longestField = 4000;
const deepestField = 20;
const emusInPixel = 9525;
const unshownPicture = "word-picture-unshown";
const widestPicture = 4000;

const pixels = (emus: string | undefined) => {
  const size = Math.round(Number(emus) / emusInPixel);

  return size > 0 && size <= widestPicture ? size : undefined;
};

const hiddenValues = new Set(["1", "true", "on"]);
const cropSides = ["l", "t", "r", "b", "cropleft", "croptop", "cropright", "cropbottom"];

const isCropped = ({ attributes }: XmlElement) =>
  cropSides.some((side) => Number.parseFloat(attributes.get(side) ?? "0") !== 0);

function drawingsIn(drawing: XmlElement, reading: Reading) {
  const drawn: Drawn = { alt: "", width: undefined, height: undefined };
  const saved: Array<string | undefined> = [];
  const boxes: Array<XmlElement> = [];
  const waiting = [drawing];
  let cropped = reading.partial;
  let hidden = false;

  for (let element = waiting.pop(); element !== undefined; element = waiting.pop()) {
    const { name, attributes, children } = element;

    if (name === "w:txbxContent") {
      boxes.push(element);
    } else if (name === "a:blip" || name === "v:imagedata") {
      saved.push(attributes.get("r:embed") ?? attributes.get("r:id"));
      cropped ||= isCropped(element);
    } else {
      cropped ||= (name === "a:srcRect" || name === "a:fillRect") && isCropped(element);

      if (name === "wp:docPr") {
        drawn.alt = (attributes.get("descr") ?? "").slice(0, longestPictureText);
        hidden ||= hiddenValues.has(attributes.get("hidden") ?? "");
      }

      if (name === "wp:extent") {
        drawn.width = pixels(attributes.get("cx"));
        drawn.height = pixels(attributes.get("cy"));
      }

      waiting.push(...[...unwrapped(children)].toReversed());
    }
  }

  if (hidden) {
    return [];
  }

  reading.boxes.push(...boxes);

  return saved.map((relationship): Inline => {
    const key = cropped ? null : reading.pictureOf(relationship, drawn);

    return { _tag: "Image", url: key ?? unshownPicture, alt: drawn.alt, title: null };
  });
}

const shifts = new Map([
  ["superscript", "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻"],
  ["subscript", "₀₁₂₃₄₅₆₇₈₉₊₋"],
]);

const shiftable = "0123456789+-";

const shifted = (value: string, shift: string | undefined) => {
  const signs = shifts.get(shift ?? "");

  return signs === undefined
    ? value
    : value.replaceAll(/[\d+\u2212-]/gu, (sign) => {
        const place = shiftable.indexOf(sign === "\u2212" ? "-" : sign);

        return signs[place] ?? sign;
      });
};

const lengthOf = (inline: Inline) =>
  inline._tag === "Text" ? inline.value.length : inline._tag === "Image" ? inline.alt.length : 0;

const marksOf = ({ bold: isBold, italic: isItalic, struck: isStruck }: TextMarks) =>
  (isBold ? bold : 0) | (isItalic ? italic : 0) | (isStruck ? struck : 0);

function piecesIn(
  parent: XmlElement,
  reading: Reading,
  under: { readonly marks: TextMarks; readonly link: string | null },
): Array<Piece> {
  const pieces: Array<Piece> = [];
  const { fields, left } = reading;

  const add = (inline: Inline, marks: number, link: string | null) => {
    if (fields.some(({ showsResult }) => !showsResult) || reading.cut) {
      return;
    }

    const followedTo = fields.findLast((field) => field.link !== null)?.link ?? link;
    const startsLink = followedTo !== null && followedTo !== reading.lastLink;

    reading.lastLink = followedTo;
    left.pieces -= 1;
    left.text -= lengthOf(inline) + (startsLink ? followedTo.length : 0);

    if (left.pieces < 0 || left.text < 0) {
      reading.cut = true;
    } else {
      pieces.push({ inline, marks, link: followedTo });
    }
  };

  const changeField = (change: string | undefined) => {
    const field = fields.at(-1);

    if (change === "begin" && fields.length < deepestField) {
      fields.push({ code: "", link: null, showsResult: false });
    } else if (change === "separate" && field !== undefined) {
      field.showsResult = true;
      field.link = linkInField(field.code);
    } else if (change === "end") {
      fields.pop();
    }
  };

  const addRun = (run: XmlElement) => {
    const properties = childNamed(run, "w:rPr");
    const styled = reading.styles(valueOf(properties && childNamed(properties, "w:rStyle"))).marks;

    const written = marksOver(
      marksOver(marksIn(properties), { ...styled, hidden: styled.hidden || undefined }),
      under.marks,
    );

    if (written.hidden) {
      return;
    }

    const marks = marksOf(written);
    const plain = (value: string) => add({ _tag: "Text", value }, marks, under.link);
    const text = (value: string) => plain(shifted(value, written.shift));

    for (const child of unwrapped(run.children)) {
      const noteKind = noteKinds.get(child.name);

      if (noteKind !== undefined) {
        const note = `${noteKind} ${child.attributes.get("w:id") ?? ""}`;

        if (!reading.notes.includes(note) && reading.notes.length < mostNotes) {
          reading.notes.push(note);
        }

        if (reading.notes.includes(note)) {
          plain(`[${reading.notes.indexOf(note) + 1}]`);
        }
      }

      switch (child.name) {
        case "w:t":
          text(child.text.replaceAll(/[\r\n]+/gu, " "));
          break;
        case "w:tab":
        case "w:ptab":
          text("\t");
          break;
        case "w:noBreakHyphen":
          text("\u2011");
          break;
        case "w:softHyphen":
          text("\u00AD");
          break;
        case "w:cr":
          add({ _tag: "HardBreak" }, 0, under.link);
          break;
        case "w:br":
          if ((child.attributes.get("w:type") ?? "textWrapping") === "textWrapping") {
            add({ _tag: "HardBreak" }, 0, under.link);
          }

          break;
        case "w:fldChar":
          changeField(child.attributes.get("w:fldCharType"));
          break;

        case "w:instrText": {
          const field = fields.at(-1);

          if (field !== undefined && !field.showsResult) {
            field.code = (field.code + child.text).slice(0, longestField);
          }

          break;
        }

        case "w:drawing":
        case "w:pict":
        case "w:object":
          for (const picture of drawingsIn(child, reading)) {
            add(picture, 0, under.link);
          }

          break;
        default:
      }
    }
  };

  for (const child of unwrapped(parent.children)) {
    if (child.name === "w:r") {
      addRun(child);
    } else if (child.name === "w:hyperlink") {
      const target = reading.links.get(child.attributes.get("r:id") ?? "");

      pieces.push(
        ...piecesIn(child, reading, {
          ...under,
          link: target?.isOutside ? linkTo(target.target) : under.link,
        }),
      );
    } else if (child.name === "w:fldSimple") {
      pieces.push(
        ...piecesIn(child, reading, {
          ...under,
          link: linkInField(child.attributes.get("w:instr") ?? "") ?? under.link,
        }),
      );
    }
  }

  return pieces;
}

const shows = ({ inline }: Piece) =>
  inline._tag === "Image" || (inline._tag === "Text" && inline.value.trim() !== "");

const headingLevels = [1, 2, 3, 4, 5, 6] as const;

function paragraphOf(paragraph: XmlElement, reading: Reading) {
  const properties = childNamed(paragraph, "w:pPr");
  const style = reading.styles(valueOf(properties && childNamed(properties, "w:pStyle")));
  const outline = outlineIn(properties);

  const heading =
    outline === undefined ? style.heading : outline === bodyText ? undefined : outline + 1;

  reading.lastLink = null;

  const pieces = piecesIn(paragraph, reading, {
    marks: heading === undefined ? style.marks : { hidden: style.marks.hidden },
    link: null,
  });

  if (!pieces.some(shows)) {
    return undefined;
  }

  if (heading !== undefined) {
    const level = headingLevels[heading - 1] ?? 6;
    const plain = pieces.map((piece) => ({ ...piece, marks: piece.marks & ~bold }));
    const block: Block = { _tag: "Heading", level, content: inlinesOf(plain) };

    return { block, place: undefined };
  }

  const written = listPlaceIn(properties);
  const { list, level } = { level: 0, ...style.place, ...written };
  const depth = level + (written.list === undefined ? style.indents : 0);
  const block: Block = { _tag: "Paragraph", content: inlinesOf(pieces) };

  return { block, place: list === undefined || list === "0" ? undefined : { list, level, depth } };
}

const lineBreak: Inline = { _tag: "HardBreak" };

function linesIn(blocks: ReadonlyArray<Block>): Array<ReadonlyArray<Inline>> {
  return blocks.flatMap((block): Array<ReadonlyArray<Inline>> => {
    if (block._tag === "Heading" || block._tag === "Paragraph") {
      return [block.content];
    }

    if (block._tag === "List") {
      return block.items.flatMap(({ blocks: within }) => linesIn(within));
    }

    return block._tag === "Table"
      ? [block.headerRow, ...block.bodyRows].flatMap(({ cells }) => {
          const filled = cells.slice(
            0,
            cells.findLastIndex(({ content }) => content.length > 0) + 1,
          );

          return filled.length === 0
            ? []
            : [
                filled.flatMap(({ content }, place) =>
                  place === 0 ? content : [{ _tag: "Text" as const, value: "\t" }, ...content],
                ),
              ];
        })
      : [];
  });
}

const cellOf = (content: ReadonlyArray<Inline>) => ({ _tag: "TableCell" as const, content });

const rowOf = (cells: ReadonlyArray<ReturnType<typeof cellOf>>) => ({
  _tag: "TableRow" as const,
  cells,
});

const firstRowLook = 0x20;

function hasHeadingRow(table: XmlElement, first: XmlElement | undefined) {
  const settings = childNamed(table, "w:tblPr");
  const look = settings && childNamed(settings, "w:tblLook");
  const rowSettings = first && childNamed(first, "w:trPr");

  if (rowSettings !== undefined && isOn(childNamed(rowSettings, "w:tblHeader"))) {
    return true;
  }

  const written = look?.attributes.get("w:firstRow");

  return written === undefined
    ? (Number.parseInt(valueOf(look) ?? "0", 16) & firstRowLook) !== 0
    : written === "1" || written === "true";
}

function tableOf(
  table: XmlElement,
  reading: Reading,
  blocksIn: (cell: XmlElement) => ReadonlyArray<Block>,
): Block | undefined {
  const saved = [...unwrapped(table.children)].filter((row) => {
    const settings = childNamed(row, "w:trPr");

    return row.name === "w:tr" && !(settings && childNamed(settings, "w:del"));
  });

  const rows: Array<Array<ReturnType<typeof cellOf>>> = [];
  let columns = 0;

  for (const row of saved) {
    if (reading.left.blocks <= 0 || reading.cut) {
      reading.cut = true;

      break;
    }

    reading.left.blocks -= 1;

    const rowSettings = childNamed(row, "w:trPr");
    const before = rowSettings && childNamed(rowSettings, "w:gridBefore");
    const indent = Math.trunc(Number(valueOf(before)));

    const cells = Array.from({ length: Math.min(Math.max(indent || 0, 0), mostTableColumns) }, () =>
      cellOf([]),
    );

    for (const cell of unwrapped(row.children)) {
      if (cell.name === "w:tc" && cells.length < mostTableColumns) {
        const settings = childNamed(cell, "w:tcPr");
        const span = Number(valueOf(settings && childNamed(settings, "w:gridSpan")) ?? 1);

        cells.push(
          cellOf(
            linesIn(blocksIn(cell)).flatMap((line, place) =>
              place === 0 ? line : [lineBreak, ...line],
            ),
          ),
        );

        for (let extra = 1; extra < span && cells.length < mostTableColumns; extra += 1) {
          cells.push(cellOf([]));
        }
      }
    }

    const widest = Math.max(columns, cells.length);

    reading.left.pieces -= widest + rows.length * (widest - columns);

    if (reading.left.pieces < 0) {
      reading.cut = true;

      break;
    }

    columns = widest;
    rows.push(cells);
  }

  if (columns === 0) {
    return undefined;
  }

  const filled = rows.map((cells) =>
    rowOf([...cells, ...Array.from({ length: columns - cells.length }, () => cellOf([]))]),
  );

  const [first, ...rest] = filled;
  const headed = first !== undefined && rest.length > 0 && hasHeadingRow(table, saved[0]);

  if (!headed) {
    reading.left.pieces -= columns;
    reading.cut ||= reading.left.pieces < 0;
  }

  return {
    _tag: "Table",
    alignments: Array.from({ length: columns }, () => "None" as const),
    headerRow: headed ? first : rowOf(Array.from({ length: columns }, () => cellOf([]))),
    bodyRows: headed ? rest : filled,
  };
}

interface OpenList {
  readonly items: Array<ListItem>;
  readonly counter: string;
  readonly ordered: boolean;
  readonly depth: number;
}

interface PlaceInList {
  readonly list: string;
  readonly level: number;
  readonly depth: number;
}

function blocksTo(reading: Reading, place: "page" | "cell" = "page") {
  const charged = place === "page" ? 1 : 0;
  const blocks: Array<Block> = [];
  const open: Array<OpenList> = [];

  const startNumber = (counter: string, level: number, start: number) => {
    const counts = reading.counts.get(counter) ?? [];
    const count = (counts[level] ?? 0) + 1;

    reading.counts.set(counter, [
      ...Array.from({ length: level }, (_, above) => counts[above] ?? 0),
      count,
    ]);

    return start + count - 1;
  };

  const addItem = (block: Block, { list, level, depth }: PlaceInList) => {
    const pattern = reading.lists({ list, level });

    if (pattern === undefined) {
      open.length = 0;
      blocks.push(block);

      return;
    }

    const { counter, ordered } = pattern;
    const number = startNumber(counter, level, pattern.start);

    while ((open.at(-1)?.depth ?? -1) > depth) {
      open.pop();
    }

    const beside = open.at(-1);

    if (beside?.depth === depth && beside.counter !== counter && (beside.ordered || ordered)) {
      open.pop();
    }

    const item: ListItem = { _tag: "ListItem", checked: null, blocks: [block] };
    const current = open.at(-1);

    if (current?.depth === depth) {
      current.items.push(item);

      return;
    }

    const items: [ListItem, ...Array<ListItem>] = [item];

    (current?.items.at(-1)?.blocks ?? blocks).push({
      _tag: "List",
      isOrdered: ordered,
      startNumber: ordered && number !== 1 ? number : null,
      items,
    });
    open.push({ items, counter, ordered, depth });
  };

  const add = (elements: Iterable<XmlElement>) => {
    for (const element of unwrapped(elements)) {
      if (reading.cut) {
        return;
      }

      if (element.name === "w:p") {
        const read = paragraphOf(element, reading);

        if (read !== undefined && reading.left.blocks < charged) {
          reading.cut = true;

          return;
        }

        if (read !== undefined) {
          reading.left.blocks -= charged;

          if (read.place === undefined) {
            open.length = 0;
            blocks.push(read.block);
          } else {
            addItem(read.block, read.place);
          }
        }

        for (const box of reading.boxes.splice(0)) {
          open.length = 0;
          add(box.children);
        }
      } else if (element.name === "w:tbl") {
        const table = tableOf(element, reading, (cell) => {
          const within = blocksTo(reading, "cell");

          within.add(cell.children);

          return within.blocks;
        });

        open.length = 0;

        if (table !== undefined) {
          blocks.push(table);
        }
      }
    }
  };

  return { blocks, add };
}

function base64Of(bytes: Uint8Array) {
  const atATime = 32_768;
  let binary = "";

  for (let from = 0; from < bytes.length; from += atATime) {
    binary += String.fromCharCode(...bytes.subarray(from, from + atATime));
  }

  return btoa(binary);
}

function picturesFrom(opened: OfficePackage) {
  const pictures: Record<string, SavedPicture> = {};
  const keys = new Map<string, string | null>();
  const left = { bytes: mostPictureBytes, pixels: mostPixelsInAll };

  const read = (target: string, drawn: Drawn) => {
    const size = opened.sizeOf(target);

    if (
      size === undefined ||
      size > largestPicture ||
      size > left.bytes ||
      keys.size >= mostPicturesTried ||
      Object.keys(pictures).length >= mostPictures
    ) {
      return null;
    }

    const bytes = opened.part(target);
    const header = bytes && pictureHeader(bytes);

    if (!bytes || !header) {
      return null;
    }

    const area = header.width * header.height;

    if (area > mostPixels || area > left.pixels) {
      return null;
    }

    const key = `word-picture-${Object.keys(pictures).length + 1}`;
    const width = drawn.width ?? header.width;

    left.bytes -= bytes.length;
    left.pixels -= area;
    pictures[key] = {
      source: `data:${header.type};base64,${base64Of(bytes)}`,
      width,
      height: drawn.height ?? Math.max(1, Math.round((width * header.height) / header.width)),
    };

    return key;
  };

  const picturesIn =
    (links: ReadonlyMap<string, Relationship>): PictureOf =>
    (relationship, drawn) => {
      const link = links.get(relationship ?? "");

      if (link === undefined || link.isOutside || link.type !== "image") {
        return null;
      }

      const known = keys.get(link.target);

      if (known !== undefined) {
        return known;
      }

      const key = read(link.target, drawn);

      keys.set(link.target, key);

      return key;
    };

  return { pictures, picturesIn };
}

export function readWordDocument(file: Uint8Array): typeof SavedWordDocument.Encoded {
  const opened = openPackage(file);
  const main = mainPart(opened);
  const saved = main === undefined ? undefined : opened.part(main);

  if (main === undefined || saved === undefined) {
    throw new Error("The file has no document.");
  }

  const { related, partOf, ofType, partOfType } = partsRelatedTo(opened, main);
  const styles = readStyles(partOfType("styles"));
  const { pictures, picturesIn } = picturesFrom(opened);

  const reading: Reading = {
    notes: [],
    styles,
    lists: readLists(partOfType("numbering"), styles),
    fields: [],
    counts: new Map(),
    boxes: [],
    left: { blocks: mostDocumentBlocks, pieces: mostDocumentPieces, text: mostDocumentText },
    links: related,
    pictureOf: picturesIn(related),
    lastLink: null,
    partial: false,
    cut: false,
  };

  const body = blocksTo(reading);

  eachElement(
    saved,
    ["w:document", "w:body", "*"],
    (element) => {
      body.add([element]);

      return !reading.cut;
    },
    {
      ...reads,
      visitCut: (started) => {
        reading.partial = true;
        body.add([started]);
        reading.cut = true;
      },
    },
  );

  const notes = new Map<string, ReadonlyArray<Block>>();

  for (const [type, name] of noteParts) {
    const saves = reading.cut || reading.notes.length === 0 ? undefined : ofType(type);
    const part = partOf(saves);

    const addNote = (note: XmlElement) => {
      const key = `${name} ${note.attributes.get("w:id") ?? ""}`;

      if (reading.notes.includes(key) && !notes.has(key)) {
        const within = blocksTo(reading);

        reading.fields.length = 0;
        within.add(note.children);
        notes.set(key, within.blocks);
      }
    };

    if (saves !== undefined && part !== undefined) {
      reading.links = relationshipsOf(opened, saves.target);
      reading.pictureOf = picturesIn(reading.links);

      eachElement(
        part,
        [`w:${type}`, name],
        (note) => {
          addNote(note);

          return !reading.cut;
        },
        {
          ...reads,
          visitCut: (started) => {
            reading.partial = true;
            addNote(started);
            reading.cut = true;
          },
        },
      );
    }
  }

  const items = reading.notes.map((key): ListItem => ({
    _tag: "ListItem",
    checked: null,
    blocks: [...(notes.get(key) ?? [])],
  }));

  const [first, ...rest] = items.slice(
    0,
    items.findLastIndex(({ blocks }) => blocks.length > 0) + 1,
  );

  const end: Array<Block> =
    first === undefined
      ? []
      : [
          { _tag: "ThematicBreak" },
          { _tag: "List", isOrdered: true, startNumber: null, items: [first, ...rest] },
        ];

  return { blocks: [...body.blocks, ...end], pictures, cut: reading.cut };
}
