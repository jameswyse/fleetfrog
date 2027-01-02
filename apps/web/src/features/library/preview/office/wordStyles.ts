import { childNamed, childrenNamed, eachElement, type XmlElement } from "./eachElement.ts";
import { mostLists, mostStyles } from "./officeLimits.ts";

export const valueOf = (element: XmlElement | undefined) => element?.attributes.get("w:val");

const offValues = new Set(["0", "false", "off"]);

export const isOn = (element: XmlElement | undefined) =>
  element !== undefined && !offValues.has(valueOf(element) ?? "");

const setting = (element: XmlElement | undefined) =>
  element === undefined ? undefined : isOn(element);

export interface TextMarks {
  readonly bold?: boolean | undefined;
  readonly italic?: boolean | undefined;
  readonly struck?: boolean | undefined;
  readonly hidden?: boolean | undefined;
  readonly shift?: string | undefined;
}

export function marksIn(properties: XmlElement | undefined): TextMarks {
  if (properties === undefined) {
    return {};
  }

  return {
    bold: setting(childNamed(properties, "w:b")),
    italic: setting(childNamed(properties, "w:i")),
    struck:
      setting(childNamed(properties, "w:strike")) ?? setting(childNamed(properties, "w:dstrike")),
    hidden: setting(childNamed(properties, "w:vanish")),
    shift: valueOf(childNamed(properties, "w:vertAlign")),
  };
}

export const marksOver = (over: TextMarks, under: TextMarks): TextMarks => ({
  bold: over.bold ?? under.bold,
  italic: over.italic ?? under.italic,
  struck: over.struck ?? under.struck,
  hidden: over.hidden ?? under.hidden,
  shift: over.shift ?? under.shift,
});

export interface ListPlace {
  readonly list: string;
  readonly level: number;
}

const deepestLevel = 8;

export function listPlaceIn(properties: XmlElement | undefined): Partial<ListPlace> {
  const numbered = properties && childNamed(properties, "w:numPr");
  const list = numbered && valueOf(childNamed(numbered, "w:numId"));
  const level = numbered && valueOf(childNamed(numbered, "w:ilvl"));

  return {
    ...(list !== undefined && { list }),
    ...(level !== undefined && {
      level: Math.min(Math.max(Math.trunc(Number(level)) || 0, 0), deepestLevel),
    }),
  };
}

export const bodyText = 9;

export function outlineIn(properties: XmlElement | undefined) {
  const written = properties && valueOf(childNamed(properties, "w:outlineLvl"));
  const level = written === undefined ? Number.NaN : Number(written);

  return Number.isInteger(level) && level >= 0 && level <= bodyText ? level : undefined;
}

interface WordStyle {
  readonly name: string;
  readonly basedOn: string | undefined;
  readonly outline: number | undefined;
  readonly place: Partial<ListPlace>;
  readonly marks: TextMarks;
}

export interface StyleFacts {
  readonly heading: number | undefined;
  readonly place: Partial<ListPlace>;
  readonly indents: number;
  readonly marks: TextMarks;
}

const noFacts: StyleFacts = { heading: undefined, place: {}, indents: 0, marks: {} };
const headingName = /^heading ([1-9])$/iu;
const indentedListName = /^list (?:bullet|number|continue) ([2-5])$/iu;

function indentsOf({ name }: WordStyle) {
  const [, depth] = indentedListName.exec(name) ?? [];

  return depth === undefined ? undefined : Number(depth) - 1;
}

const longestChain = 20;

function headingOf({ name, outline }: WordStyle) {
  const [, level] = headingName.exec(name) ?? [];

  if (level !== undefined) {
    return Number(level);
  }

  if (name.toLowerCase() === "title") {
    return 1;
  }

  return outline === undefined ? undefined : outline === bodyText ? 0 : outline + 1;
}

export function readStyles(part: Uint8Array | undefined) {
  const styles = new Map<string, WordStyle>();
  const known = new Map<string, StyleFacts>();

  if (part !== undefined) {
    eachElement(part, ["w:styles", "w:style"], (style) => {
      const paragraph = childNamed(style, "w:pPr");

      styles.set(style.attributes.get("w:styleId") ?? "", {
        name: valueOf(childNamed(style, "w:name")) ?? "",
        basedOn: valueOf(childNamed(style, "w:basedOn")),
        outline: outlineIn(paragraph),
        place: listPlaceIn(paragraph),
        marks: marksIn(childNamed(style, "w:rPr")),
      });

      return styles.size < mostStyles;
    });
  }

  return (id: string | undefined): StyleFacts => {
    const found = id === undefined ? undefined : known.get(id);

    if (id === undefined || found !== undefined) {
      return found ?? noFacts;
    }

    let facts = noFacts;
    let heading: number | undefined;
    let indents: number | undefined;
    let next: string | undefined = id;

    for (let link = 0; link < longestChain && next !== undefined; link += 1) {
      const style = styles.get(next);

      if (style === undefined) {
        break;
      }

      heading ??= headingOf(style);
      indents ??= indentsOf(style);
      facts = {
        heading: undefined,
        indents: 0,
        place: { ...style.place, ...facts.place },
        marks: marksOver(facts.marks, style.marks),
      };
      next = style.basedOn;
    }

    const read = { ...facts, heading: heading === 0 ? undefined : heading, indents: indents ?? 0 };

    known.set(id, read);

    return read;
  };
}

export type Styles = ReturnType<typeof readStyles>;

export interface ListLevel {
  readonly ordered: boolean;
  readonly start: number;
}

export interface CountedLevel extends ListLevel {
  readonly counter: string;
}

interface ListPattern {
  readonly levels: Map<number, ListLevel>;
  readonly linked: string | undefined;
}

const unorderedFormats = new Set(["bullet", "none"]);
const plainLevel: ListLevel = { ordered: false, start: 1 };
const startOf = (element: XmlElement | undefined) => Math.trunc(Number(valueOf(element) ?? 1)) || 0;

export function readLists(part: Uint8Array | undefined, styles: Styles) {
  const patterns = new Map<string, ListPattern>();

  const lists = new Map<
    string,
    { readonly pattern: string; readonly starts: Map<number, number> }
  >();

  if (part !== undefined) {
    eachElement(part, ["w:numbering", "*"], (element) => {
      if (element.name === "w:abstractNum") {
        patterns.set(element.attributes.get("w:abstractNumId") ?? "", {
          levels: new Map(
            childrenNamed(element, "w:lvl").map((level) => [
              Number(level.attributes.get("w:ilvl") ?? 0),
              {
                ordered: !unorderedFormats.has(valueOf(childNamed(level, "w:numFmt")) ?? "decimal"),
                start: startOf(childNamed(level, "w:start")),
              },
            ]),
          ),
          linked: valueOf(childNamed(element, "w:numStyleLink")),
        });
      }

      if (element.name === "w:num") {
        lists.set(element.attributes.get("w:numId") ?? "", {
          pattern: valueOf(childNamed(element, "w:abstractNumId")) ?? "",
          starts: new Map(
            childrenNamed(element, "w:lvlOverride").flatMap((override) => {
              const start = childNamed(override, "w:startOverride");

              return start === undefined
                ? []
                : [[Number(override.attributes.get("w:ilvl") ?? 0), startOf(start)] as const];
            }),
          ),
        });
      }

      return patterns.size + lists.size < mostLists;
    });
  }

  const patternOf = (list: string) => {
    const pattern = patterns.get(lists.get(list)?.pattern ?? "");
    const linked = pattern?.linked === undefined ? undefined : styles(pattern.linked).place.list;

    return linked === undefined
      ? pattern
      : (patterns.get(lists.get(linked)?.pattern ?? "") ?? pattern);
  };

  return ({ list, level }: ListPlace): CountedLevel | undefined => {
    const saved = lists.get(list);

    if (saved === undefined) {
      return undefined;
    }

    const written = patternOf(list)?.levels.get(level) ?? plainLevel;

    return {
      ...written,
      start: saved.starts.get(level) ?? written.start,
      counter: saved.starts.size > 0 ? `list ${list}` : `pattern ${saved.pattern}`,
    };
  };
}

export type Lists = ReturnType<typeof readLists>;
