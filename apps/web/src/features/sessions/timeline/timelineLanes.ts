import type { Html } from "effect/ui/html";

import type { AxisTick } from "./axisTicks.ts";
import type { Span } from "./timeSplit.ts";

export const columns =
  "grid grid-cols-[minmax(0,1fr)_6.5rem_3.75rem] items-center gap-x-2 ps-2 pe-3 max-xs:grid-cols-[minmax(0,1fr)_auto] @timeline:gap-x-3 @timeline:grid-cols-[minmax(0,min(24rem,38%))_minmax(0,1fr)_6.75rem_4.75rem] @timeline:px-3 ";

const narrowestBar = 0.0025;

const percentage = (part: number) => `${(part * 100).toFixed(3)}%`;

export function timeAxis<M>(h: Html.H<M>, ticks: ReadonlyArray<AxisTick>, length: number) {
  return h.svg
    .attr("aria-hidden", "true")
    .class("h-4 w-full overflow-visible")
    .children(
      ticks.map(({ at, label }) =>
        h.svgText
          .key(String(at))
          .attrs({
            x: percentage(at / length),
            y: "12",
            "text-anchor": at < length * 0.1 ? "start" : at > length * 0.9 ? "end" : "middle",
          })
          .class("fill-ink-muted tabular-nums")
          .children(label),
      ),
    );
}

export function lane<M>(
  h: Html.H<M>,
  spans: ReadonlyArray<Span>,
  { length, color }: { readonly length: number | null; readonly color: string },
) {
  return h.svg
    .attr("aria-hidden", "true")
    .class("block h-5 w-full overflow-visible")
    .children(
      h.line
        .key("line")
        .attrs({ x1: "0", x2: "100%", y1: "10", y2: "10" })
        .class("stroke-line stroke-1"),
      length !== null &&
        spans.map(({ start, end }, index) => {
          if (start === null) {
            return null;
          }

          const width = Math.max(narrowestBar, ((end ?? start) - start) / length);

          return h.rect
            .key(String(index))
            .attrs({
              x: percentage(Math.min(start / length, 1 - width)),
              y: "5",
              width: percentage(width),
              height: "10",
            })
            .class("stroke-2 [stroke-linejoin:round] " + color);
        }),
    );
}
