import { placeOn } from "./timeScale.ts";

import type { Html } from "effect/ui/html";

import type { AxisTick } from "./axisTicks.ts";
import type { TimeScale } from "./timeScale.ts";
import type { Span } from "./timeSplit.ts";

export const columns =
  "grid grid-cols-[minmax(0,1fr)_6.5rem_3.75rem] items-center gap-x-2 ps-2 pe-3 max-xs:grid-cols-[minmax(0,1fr)_auto] @timeline:gap-x-3 @timeline:grid-cols-[minmax(0,min(24rem,38%))_minmax(0,1fr)_6.75rem_4.75rem] @timeline:px-3 ";

export const indents = ["", "ps-3 @timeline:ps-5", "ps-6 @timeline:ps-10", "ps-9 @timeline:ps-15"];

export const deepestIndent = "ps-12 @timeline:ps-20";

const narrowestBar = 0.0025;

const percentage = (part: number) => `${(part * 100).toFixed(3)}%`;

function breaks<M>(h: Html.H<M>, scale: TimeScale, middle: number) {
  return scale.waits.map(({ start, end }) =>
    h.svg
      .key(`wait-${start}`)
      .attrs({ x: percentage(placeOn(scale, (start + end) / 2)), y: String(middle) })
      .class("overflow-visible")
      .children(
        h.path.attr("d", "M-1.5 8 L1.5 -8").class("stroke-surface stroke-6"),
        h.path
          .attr("d", "M-4.5 7 L-1.5 -7 M1.5 7 L4.5 -7")
          .class("fill-none stroke-ink-muted stroke-1"),
      ),
  );
}

export function timeAxis<M>(h: Html.H<M>, ticks: ReadonlyArray<AxisTick>, scale: TimeScale) {
  return h.svg
    .attr("aria-hidden", "true")
    .class("h-4 w-full overflow-visible")
    .children(
      ticks.map(({ at, label }) => {
        const place = placeOn(scale, at);

        return h.svgText
          .key(String(at))
          .attrs({
            x: percentage(place),
            y: "12",
            "text-anchor": place < 0.1 ? "start" : place > 0.9 ? "end" : "middle",
          })
          .class("fill-ink-muted tabular-nums")
          .children(label);
      }),
    );
}

export function lane<M>(
  h: Html.H<M>,
  spans: ReadonlyArray<Span>,
  { scale, color }: { readonly scale: TimeScale | null; readonly color: string },
) {
  return h.svg
    .attr("aria-hidden", "true")
    .class("block h-5 w-full overflow-visible")
    .children(
      h.line
        .key("line")
        .attrs({ x1: "0", x2: "100%", y1: "10", y2: "10" })
        .class("stroke-line stroke-1"),
      scale !== null &&
        spans.map(({ start, end }, index) => {
          if (start === null) {
            return null;
          }

          const from = placeOn(scale, start);
          const width = Math.max(narrowestBar, placeOn(scale, end ?? start) - from);

          return h.rect
            .key(String(index))
            .attrs({
              x: percentage(Math.min(from, 1 - width)),
              y: "5",
              width: percentage(width),
              height: "10",
            })
            .class("stroke-2 [stroke-linejoin:round] " + color);
        }),
      scale !== null && breaks(h, scale, 10),
    );
}
