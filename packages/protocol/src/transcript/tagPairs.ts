import type { Fence } from "./fences.ts";
import type { SourceLine, SourceRange } from "./sourceLines.ts";

interface Tag extends SourceRange {
  readonly name: string;
  readonly kind: "open" | "close" | "empty";
  readonly attributes: string;
  readonly line: number;
}

export interface TagPair {
  readonly name: string;
  readonly attributes: string;
  readonly open: SourceRange;
  readonly close: SourceRange;
  readonly firstLine: number;
  readonly lastLine: number;
  readonly markup: boolean;
}

const htmlNames = new Set(
  (
    "a abbr address article aside audio b base blockquote body br button canvas caption center cite " +
    "code col colgroup data datalist dd del details dfn dialog div dl dt em embed fieldset figcaption " +
    "figure font footer form h1 h2 h3 h4 h5 h6 head header hr html i iframe img input ins kbd label " +
    "legend li link main map mark math menu meta meter nav noscript object ol optgroup option output p " +
    "param picture pre progress q s samp script search section select slot small source span strong " +
    "style sub summary sup svg table tbody td template textarea tfoot th thead time title tr track u " +
    "ul var video wbr"
  ).split(" "),
);

const alsoFields = new Set(
  "address code data details input label link object output source summary time title".split(" "),
);

const componentName = /^(?:[A-Z](?=[A-Za-z0-9]*[a-z])[A-Za-z0-9]*|[A-Z])(?:\.[A-Za-z0-9]+)*$/;

const tagOrInlineCode =
  /(?<!`)(`+)(?!`).*?[^`]\1(?!`)|<(\/?)([A-Za-z][\w:.-]*)((?:\s(?:[^<>"'\n]|"[^"\n]*"|'[^'\n]*')*)?\/?)>/g;

const isMarkup = (name: string, attributes: string) =>
  htmlNames.has(name) || componentName.test(name) || /=\{/.test(attributes);

function tagKind(slash: string | undefined, written: string) {
  if (slash === "/") {
    return "close";
  }

  return written.endsWith("/") ? "empty" : "open";
}

function tagsOn({ from, text }: SourceLine, line: number): ReadonlyArray<Tag> {
  if (!text.includes("<")) {
    return [];
  }

  return Array.from(text.matchAll(tagOrInlineCode)).flatMap(
    ({ index, 0: whole, 2: slash, 3: name, 4: written = "" }): ReadonlyArray<Tag> =>
      name === undefined
        ? []
        : [
            {
              name,
              kind: tagKind(slash, written),
              attributes: written.replace(/\/$/, "").trim(),
              from: from + index,
              to: from + index + whole.length,
              line,
            },
          ],
  );
}

export function findTagPairs(
  lines: ReadonlyArray<SourceLine>,
  fences: ReadonlyMap<number, Fence>,
  { cut, nextWord }: { readonly cut: boolean; readonly nextWord: (at: number) => number },
): ReadonlyArray<TagPair> {
  const pairs: Array<TagPair> = [];
  const waiting: Array<Tag> = [];
  const waitingFor = new Map<string, number>();

  const pair = (
    { name, attributes, from, to, line }: Tag,
    close: SourceRange & { readonly line: number },
  ) =>
    pairs.push({
      name,
      attributes,
      open: { from, to },
      close: { from: close.from, to: close.to },
      firstLine: line,
      lastLine: close.line,
      markup: isMarkup(name, attributes),
    });

  const take = () => {
    const tag = waiting.pop();

    if (tag !== undefined) {
      waitingFor.set(tag.name, (waitingFor.get(tag.name) ?? 1) - 1);
    }

    return tag;
  };

  for (let line = 0; line < lines.length; line++) {
    const fence = fences.get(line);

    if (fence?.closed) {
      line = fence.last;
      continue;
    }

    for (const tag of tagsOn(lines[line] ?? { from: 0, to: 0, text: "" }, line)) {
      const waitingCount = waitingFor.get(tag.name) ?? 0;

      if (tag.kind === "empty") {
        pair(tag, { from: tag.to, to: tag.to, line });
      } else if (tag.kind === "open") {
        waiting.push(tag);
        waitingFor.set(tag.name, waitingCount + 1);
      } else if (waitingCount > 0) {
        let open = take();

        while (open !== undefined && open.name !== tag.name) {
          open = take();
        }

        if (open !== undefined) {
          pair(open, tag);
        }
      }
    }
  }

  const last = lines.at(-1);

  if (cut && last !== undefined) {
    const end = { from: last.to, to: last.to, line: lines.length };

    for (const open of waiting) {
      const startsLine = nextWord(lines[open.line]?.from ?? 0) === open.from;

      if (startsLine && !isMarkup(open.name, open.attributes)) {
        pair(open, end);
      }
    }
  }

  return pairs.toSorted((left, right) => left.open.from - right.open.from);
}

export const mayBeField = ({ name, attributes }: TagPair) =>
  alsoFields.has(name) && attributes === "";
