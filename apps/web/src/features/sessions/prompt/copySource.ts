import { Effect, Schema, Stream } from "effect";
import { Component, Mount } from "effect/ui";

const leaf = "[data-from]";

function positionIn(element: HTMLElement, node: Node, offset: number) {
  const { from, to, label } = element.dataset;

  if (label !== undefined || !element.contains(node)) {
    return null;
  }

  const before = document.createRange();
  before.setStart(element, 0);
  before.setEnd(node, offset);

  return Math.min(Number(from) + before.toString().length, Number(to));
}

function holdsSelection(element: HTMLElement, range: Range) {
  if (!range.intersectsNode(element)) {
    return false;
  }

  const held = document.createRange();
  held.selectNodeContents(element);

  if (element.contains(range.startContainer)) {
    held.setStart(range.startContainer, range.startOffset);
  }

  if (element.contains(range.endContainer)) {
    held.setEnd(range.endContainer, range.endOffset);
  }

  return held.toString() !== "";
}

function reachesPast(body: HTMLElement, { endContainer, endOffset }: Range) {
  if (body.contains(endContainer)) {
    return false;
  }

  const past = document.createRange();
  past.setStartAfter(body);
  past.setEnd(endContainer, endOffset);

  return past.toString().trim() !== "";
}

function selectedSource(body: HTMLElement, source: string) {
  const selection = document.getSelection();

  if (selection === null || selection.rangeCount !== 1 || selection.isCollapsed) {
    return null;
  }

  const range = selection.getRangeAt(0);

  if (!body.contains(range.startContainer) || reachesPast(body, range)) {
    return null;
  }

  const leaves = Array.from(body.querySelectorAll<HTMLElement>(leaf));
  const selected = leaves.filter((element) => holdsSelection(element, range));

  const [first] = selected;
  const last = selected.at(-1);

  if (first === undefined || last === undefined) {
    return null;
  }

  const firstFrom = Number(first.dataset["from"]);
  const lastTo = Number(last.dataset["to"]);
  const from = positionIn(first, range.startContainer, range.startOffset) ?? firstFrom;
  const to = positionIn(last, range.endContainer, range.endOffset) ?? lastTo;

  if (first === last) {
    return source.slice(from, to);
  }

  const wholeFrom = first === leaves[0] ? 0 : Number(first.dataset["wholeFrom"] ?? firstFrom);

  const wholeTo =
    last === leaves.at(-1) ? source.length : Number(last.dataset["wholeTo"] ?? lastTo);

  return source.slice(from === firstFrom ? wholeFrom : from, to === lastTo ? wholeTo : to);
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
