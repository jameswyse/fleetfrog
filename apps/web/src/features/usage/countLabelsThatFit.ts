import { Effect, Queue, Schema, Stream } from "effect";
import { Mount } from "effect/ui";

const gapInEms = 0.75;

function widestLabel(axis: SVGSVGElement, labels: ReadonlyArray<string>) {
  const { fontWeight, fontSize, fontFamily } = getComputedStyle(axis);
  const context = document.createElement("canvas").getContext("2d");

  if (context === null) {
    return Infinity;
  }

  context.font = `${fontWeight} ${fontSize} ${fontFamily}`;

  return (
    Math.max(...labels.map((label) => context.measureText(label).width)) +
    Number.parseFloat(fontSize) * gapInEms
  );
}

export const countLabelsThatFit = Mount.makeStream(
  "CountLabelsThatFit",
  { args: { labels: Schema.Array(Schema.String) } },
  (axis: SVGSVGElement, _, changes) =>
    changes.pipe(
      Stream.switchMap(({ labels }) =>
        Stream.callback<number>((queue) =>
          Effect.acquireRelease(
            Effect.sync(() => {
              const observer = new ResizeObserver(() => {
                const { width } = axis.getBoundingClientRect();

                if (width > 0) {
                  Queue.offerUnsafe(queue, width / widestLabel(axis, labels));
                }
              });

              observer.observe(axis);

              return observer;
            }),
            (observer) => Effect.sync(() => observer.disconnect()),
          ),
        ),
      ),
      Stream.changes,
    ),
);
