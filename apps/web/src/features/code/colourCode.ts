import { Effect, Schema, Stream } from "effect";
import { Component, Mount } from "effect/ui";

import { EditedLine } from "../diff/editedLines.ts";

import type * as CodeTokens from "./codeTokens.ts";
import type { ColouredRange } from "./codeTokens.ts";

const mostColoured = 12_000;
const longestLine = 1000;
const nearby = "600px";

const isColoured = (lines: ReadonlyArray<string>) =>
  "highlights" in CSS &&
  lines.reduce((total, line) => total + line.length + 1, 0) <= mostColoured &&
  lines.every((line) => line.length <= longestLine);

const nearView = (block: Element) =>
  Effect.callback<void>((resume) => {
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some(({ isIntersecting }) => isIntersecting)) {
          resume(Effect.void);
        }
      },
      { rootMargin: nearby },
    );

    observer.observe(block);

    return Effect.sync(() => observer.disconnect());
  });

function unmarkedTextOf(block: Element) {
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  const nodes: Array<{ readonly node: Node; readonly from: number; readonly to: number }> = [];
  let from = 0;

  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const to = from + (node.nodeValue?.length ?? 0);

    if (node.parentElement?.closest("mark") === null) {
      nodes.push({ node, from, to });
    }

    from = to;
  }

  return nodes;
}

function addColours(block: Element, coloured: ReadonlyArray<ColouredRange>) {
  const nodes = unmarkedTextOf(block);
  const added: Array<() => void> = [];
  let first = 0;

  for (const { from, to, colour } of coloured) {
    while ((nodes[first]?.to ?? Number.POSITIVE_INFINITY) <= from) {
      first++;
    }

    for (let index = first; (nodes[index]?.from ?? Number.POSITIVE_INFINITY) < to; index++) {
      const text = nodes[index];

      if (text === undefined) {
        break;
      }

      const range = new StaticRange({
        startContainer: text.node,
        startOffset: Math.max(from - text.from, 0),
        endContainer: text.node,
        endOffset: Math.min(to, text.to) - text.from,
      });

      const name = `code-${colour}`;
      const highlight = CSS.highlights.get(name) ?? new Highlight();

      CSS.highlights.set(name, highlight.add(range));
      added.push(() => highlight.delete(range));
    }
  }

  return added;
}

const colourNearView = (
  block: Element,
  read: (tokens: typeof CodeTokens) => ReadonlyArray<ColouredRange>,
) =>
  Stream.fromEffect(
    Effect.gen(function* () {
      yield* nearView(block);
      const tokens = yield* Effect.promise(() => import("./codeTokens.ts"));

      yield* Effect.acquireRelease(
        Effect.sync(() => addColours(block, read(tokens))),
        (added) => Effect.sync(() => added.forEach((remove) => remove())),
      );

      return yield* Effect.never;
    }).pipe(Effect.scoped, Effect.ignoreCause({ log: true })),
  );

export const colourCode = Mount.make(
  "ColourCode",
  { args: { code: Schema.String, language: Schema.NullOr(Schema.String), marks: Schema.String } },
  (block: HTMLElement, _args, changes) =>
    changes.pipe(
      Stream.switchMap(({ code, language }) =>
        isColoured(code.split("\n"))
          ? colourNearView(block, ({ codeColours }) => codeColours(code, language))
          : Stream.empty,
      ),
      Stream.runDrain,
      Effect.as(Component.noop),
    ),
);

export const colourEdit = Mount.make(
  "ColourEdit",
  { args: { lines: Schema.Array(EditedLine), path: Schema.String, marks: Schema.String } },
  (block: HTMLElement, _args, changes) =>
    changes.pipe(
      Stream.switchMap(({ lines, path }) =>
        isColoured(lines.map(({ text }) => text))
          ? colourNearView(block, ({ editColours }) => editColours(lines, path))
          : Stream.empty,
      ),
      Stream.runDrain,
      Effect.as(Component.noop),
    ),
);
