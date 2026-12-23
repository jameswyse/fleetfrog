import { Effect, Schema, Stream } from "effect";
import { Component, Mount } from "effect/ui";

import type { ColouredRange } from "./codeTokens.ts";

const mostColoured = 12_000;
const longestLine = 1000;
const nearby = "600px";

const isColoured = (code: string) =>
  "highlights" in CSS &&
  code.length <= mostColoured &&
  code.split("\n").every((line) => line.length <= longestLine);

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

function textNodesOf(block: Element) {
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  const nodes: Array<{ readonly node: Node; readonly from: number; readonly to: number }> = [];
  let from = 0;

  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const to = from + (node.nodeValue?.length ?? 0);
    nodes.push({ node, from, to });
    from = to;
  }

  return nodes;
}

function addColours(block: Element, coloured: ReadonlyArray<ColouredRange>) {
  const nodes = textNodesOf(block);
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

export const colourCode = Mount.make(
  "ColourCode",
  { args: { code: Schema.String, language: Schema.NullOr(Schema.String), marks: Schema.String } },
  (block: HTMLElement, _args, changes) =>
    changes.pipe(
      Stream.switchMap(({ code, language }) =>
        isColoured(code)
          ? Stream.fromEffect(
              Effect.gen(function* () {
                yield* nearView(block);
                const { codeColours } = yield* Effect.promise(() => import("./codeTokens.ts"));

                yield* Effect.acquireRelease(
                  Effect.sync(() => addColours(block, codeColours(code, language))),
                  (added) => Effect.sync(() => added.forEach((remove) => remove())),
                );

                return yield* Effect.never;
              }).pipe(Effect.scoped, Effect.ignoreCause({ log: true })),
            )
          : Stream.empty,
      ),
      Stream.runDrain,
      Effect.as(Component.noop),
    ),
);
