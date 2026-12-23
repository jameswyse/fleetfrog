import { Effect, Schema, Stream } from "effect";
import { Component, Mount } from "effect/ui";

const leaf = "[data-from]";

function positionIn(element: HTMLElement, node: Node, offset: number) {
  const { from, to, whole } = element.dataset;

  if (whole !== undefined) {
    return null;
  }

  const before = document.createRange();
  before.setStart(element, 0);
  before.setEnd(node, offset);

  return Math.min(Number(from) + before.toString().length, Number(to));
}

function selectedSource(body: HTMLElement, source: string) {
  const selection = document.getSelection();

  if (selection === null || selection.rangeCount !== 1 || selection.isCollapsed) {
    return null;
  }

  const range = selection.getRangeAt(0);

  if (!body.contains(range.commonAncestorContainer)) {
    return null;
  }

  const selected = Array.from(body.querySelectorAll<HTMLElement>(leaf)).filter((element) =>
    range.intersectsNode(element),
  );

  const [first] = selected;
  const last = selected.at(-1);

  if (first === undefined || last === undefined) {
    return null;
  }

  const from = first.contains(range.startContainer)
    ? positionIn(first, range.startContainer, range.startOffset)
    : null;

  const to = last.contains(range.endContainer)
    ? positionIn(last, range.endContainer, range.endOffset)
    : null;

  return source.slice(from ?? Number(first.dataset["from"]), to ?? Number(last.dataset["to"]));
}

const answerCopies = (body: HTMLElement, source: string) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const listening = new AbortController();

      body.addEventListener(
        "copy",
        (event) => {
          const text = selectedSource(body, source);

          if (text !== null && event.clipboardData !== null) {
            event.clipboardData.setData("text/plain", text);
            event.preventDefault();
          }
        },
        { signal: listening.signal },
      );

      return listening;
    }),
    (listening) => Effect.sync(() => listening.abort()),
  );

export const copySource = Mount.make(
  "CopySource",
  { args: { source: Schema.String } },
  (body: HTMLElement, _args, changes) =>
    changes.pipe(
      Stream.switchMap(({ source }) =>
        Stream.fromEffect(
          answerCopies(body, source).pipe(Effect.andThen(Effect.never), Effect.scoped),
        ),
      ),
      Stream.runDrain,
      Effect.as(Component.noop),
    ),
);
