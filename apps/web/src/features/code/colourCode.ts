import { Effect, Schema, Stream } from "effect";
import { Component, Mount } from "effect/ui";

import { EditedLine } from "../diff/editedLines.ts";

import type * as CodeTokens from "./codeTokens.ts";
import type { ColouredRange } from "./codeTokens.ts";

const mostColoured = 12_000;
const longestLine = 1000;
const nearby = "600px";

const hasShortLines = (code: string) =>
  "highlights" in CSS && code.split("\n").every((line) => line.length <= longestLine);

const isColoured = (code: string) => code.length <= mostColoured && hasShortLines(code);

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

const colourNearView = (block: Element, read: Effect.Effect<ReadonlyArray<ColouredRange>>) =>
  Stream.fromEffect(
    Effect.gen(function* () {
      yield* nearView(block);
      const coloured = yield* read;

      yield* Effect.acquireRelease(
        Effect.sync(() => addColours(block, coloured)),
        (added) => Effect.sync(() => added.forEach((remove) => remove())),
      );

      return yield* Effect.never;
    }).pipe(Effect.scoped, Effect.ignoreCause({ log: true })),
  );

const readHere = (read: (tokens: typeof CodeTokens) => ReadonlyArray<ColouredRange>) =>
  Effect.promise(() => import("./codeTokens.ts")).pipe(Effect.map(read));

const FileColours = Schema.Array(
  Schema.Struct({
    from: Schema.Int,
    to: Schema.Int,
    colour: Schema.Literals(["comment", "string", "keyword", "number", "inserted", "deleted"]),
  }),
);

const readInWorker = (code: string, path: string) =>
  Effect.acquireUseRelease(
    Effect.sync(
      () => new Worker(new URL("./fileColoursWorker.ts", import.meta.url), { type: "module" }),
    ),
    (worker) =>
      Effect.callback<unknown>((resume) => {
        worker.addEventListener("message", ({ data }) => resume(Effect.succeed(data)));
        worker.addEventListener("error", (cause) => resume(Effect.die(cause)));
        worker.postMessage({ code, path }, []);
      }).pipe(Effect.flatMap(Schema.decodeUnknownEffect(FileColours)), Effect.timeout("5 seconds")),
    (worker) => Effect.sync(() => worker.terminate()),
  ).pipe(Effect.orDie);

export const colourCode = Mount.make(
  "ColourCode",
  { args: { code: Schema.String, language: Schema.NullOr(Schema.String), marks: Schema.String } },
  (block: HTMLElement, _args, changes) =>
    changes.pipe(
      Stream.switchMap(({ code, language }) =>
        isColoured(code)
          ? colourNearView(
              block,
              readHere(({ codeColours }) => codeColours(code, language)),
            )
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
        isColoured(lines.map(({ text }) => text).join("\n"))
          ? colourNearView(
              block,
              readHere(({ editColours }) => editColours(lines, path)),
            )
          : Stream.empty,
      ),
      Stream.runDrain,
      Effect.as(Component.noop),
    ),
);

export const colourFile = Mount.make(
  "ColourFile",
  { args: { code: Schema.String, path: Schema.String, marks: Schema.String } },
  (block: HTMLElement, _args, changes) =>
    changes.pipe(
      Stream.switchMap(({ code, path }) =>
        hasShortLines(code) ? colourNearView(block, readInWorker(code, path)) : Stream.empty,
      ),
      Stream.runDrain,
      Effect.as(Component.noop),
    ),
);
