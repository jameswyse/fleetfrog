import { plural } from "#/ui/plural.ts";

import { percent } from "../../fleet/systemFormat.ts";
import { columns } from "./timelineLanes.ts";
import { placeOn, type TimeScale } from "./timeScale.ts";

import type { Html } from "effect/ui/html";

import type { PromptMachineUsage } from "@fleetfrog/protocol/domain/history";

const metrics = [
  { name: "cpu", label: "Machine CPU", colour: "stroke-chart-3" },
  { name: "memory", label: "Machine memory", colour: "stroke-chart-4" },
  { name: "gpu", label: "Machine GPU", colour: "stroke-chart-5" },
] as const;

export function machineUsage<M>(h: Html.H<M>, usage: PromptMachineUsage, scale: TimeScale | null) {
  if (!scale) {
    return null;
  }

  return h.section
    .key("machine")
    .attr("aria-label", "Machine use during this prompt")
    .class("space-y-2 border-b border-line py-3 text-[0.8125rem] text-ink-muted tabular-nums")
    .children(
      metrics.map(({ name, label, colour }) => {
        const readings = usage[name];

        if (!readings) {
          return null;
        }

        const single = readings.readings === 1;

        return h.div
          .key(name)
          .class(columns + "@max-timeline:flex @max-timeline:flex-wrap @max-timeline:gap-y-1")
          .children(
            h.div
              .class("flex flex-wrap items-baseline gap-x-3 @max-timeline:w-full")
              .children(
                h.span.class("font-medium text-ink").children(label),
                h.span.children(plural(readings.readings, "reading")),
              ),
            h.svg
              .attr("aria-hidden", "true")
              .class(
                "block h-6 w-full overflow-visible border-b border-line @max-timeline:order-last",
              )
              .children(
                usage.samples.map((sample) => {
                  const value = sample[name];

                  if (value === null) {
                    return null;
                  }

                  const x = `${placeOn(scale, sample.offsetMs) * 100}%`;

                  return h.line
                    .key(String(sample.offsetMs))
                    .attrs({
                      x1: x,
                      x2: x,
                      y1: "100%",
                      y2: `${100 - value * 100}%`,
                      "stroke-linecap": "round",
                    })
                    .class(colour + " stroke-[4]");
                }),
              ),
            h.span
              .class("text-end font-medium text-ink")
              .children(percent.format(readings.average), !single && " average"),
            !single && h.span.class("text-end").children(percent.format(readings.peak), " peak"),
          );
      }),
    );
}
