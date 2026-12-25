import { Effect } from "effect";
import { Component, Mount, Renderer } from "effect/ui";

import { linkScroller } from "../../markdown/followLinks.ts";
import { linesIn, pairLines } from "./changedText.ts";

export const textRevision = "data-text-revision";

const mostHeld = 24;

interface ShownText {
  readonly revision: string | null;
  readonly lines: ReadonlyArray<string>;
  readonly starts: ReadonlyArray<number>;
}

function shownIn(text: HTMLElement): ShownText {
  const lines = linesIn(text.textContent);
  let start = 0;

  const starts = lines.map((line) => {
    const from = start;
    start += line.length;

    return from;
  });

  return { revision: text.getAttribute(textRevision), lines, starts };
}

function lineBox(text: HTMLElement, start: number) {
  const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
  let before = 0;

  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const length = node.textContent?.length ?? 0;

    if (start < before + length) {
      const range = document.createRange();
      range.setStart(node, start - before);
      range.setEnd(node, start - before + 1);

      return range.getBoundingClientRect();
    }

    before += length;
  }

  return null;
}

function appearsOnce(lines: ReadonlyArray<string>, line: string | undefined) {
  const place = line === undefined ? -1 : lines.indexOf(line);

  return place !== -1 && lines.indexOf(lines[place] ?? "", place + 1) === -1;
}

const isBlank = (line: string | undefined) => line === undefined || line.trim() === "";

function linesFrom(text: HTMLElement, { lines, starts }: ShownText, edge: number) {
  const filled = lines.flatMap((line, index) => (isBlank(line) ? [] : [index]));

  const lastBoxOf = (index: number) =>
    lineBox(text, (starts[index] ?? 0) + (lines[index] ?? "").trimEnd().length - 1);

  let low = 0;
  let high = filled.length;

  while (low < high) {
    const middle = Math.floor((low + high) / 2);

    if ((lastBoxOf(filled[middle] ?? 0)?.bottom ?? 0) > edge) {
      high = middle;
    } else {
      low = middle + 1;
    }
  }

  return filled
    .slice(low, low + mostHeld)
    .map((line) => ({ line, top: (lineBox(text, starts[line] ?? 0)?.top ?? edge) - edge }));
}

export const holdTextPlace = Mount.make("HoldTextPlace", {}, (text: HTMLElement) =>
  Effect.gen(function* () {
    const scroller = text.closest(`[${linkScroller}]`);

    if (scroller !== null) {
      const edgeOf = () => scroller.getBoundingClientRect().top;
      let shown = shownIn(text);
      let held: ReturnType<typeof linesFrom> = [];
      let scrolled = 0;

      yield* Renderer.onFlush({
        before: () => {
          scrolled = scroller.scrollTop;
          held = scrolled > 0 ? linesFrom(text, shown, edgeOf()) : [];
        },
        after: () => {
          if (text.getAttribute(textRevision) === shown.revision) {
            return;
          }

          const before = shown;
          shown = shownIn(text);

          const places = new Map(
            Array.from(pairLines(before.lines, shown.lines), ([now, then]) => [then, now]),
          );

          const surviving = held.filter(({ line }) => places.has(line));

          const kept =
            surviving.find(
              ({ line }) =>
                appearsOnce(before.lines, before.lines[line]) &&
                appearsOnce(shown.lines, before.lines[line]),
            ) ?? surviving[0];

          const start = shown.starts[places.get(kept?.line ?? -1) ?? -1];
          const box = start === undefined ? null : lineBox(text, start);

          if (kept !== undefined && box !== null) {
            const moved = box.top - edgeOf() + scroller.scrollTop - scrolled - kept.top;

            if (Math.abs(moved) >= 0.5) {
              scroller.scrollTop = scrolled + moved;
            }
          }
        },
      });
    }

    return Component.noop;
  }),
);
