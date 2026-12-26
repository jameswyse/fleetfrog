import { Array, Schema } from "effect";
import { Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { followPointer } from "#/ui/followPointer.ts";
import { InsightOverview } from "@fleetfrog/protocol/domain/insights";

import { amountText, describeDays, describeStart, shortStart } from "../usage/usageLabels.ts";
import { chartStep, slotStarts } from "../usage/usageView.ts";
import { duration } from "./measures.ts";

const Cursor = Schema.NullOr(Schema.Finite);
const Message = UiSchema.TaggedEnum({ Pointed: { cursor: Cursor } });
const point = (cursor: number | null) => Message.Pointed({ cursor });
const percent = (value: number) => `${100 * value}%`;

export const InsightTrend = Html.component({
  name: "InsightTrend",
  props: Schema.Struct({
    measure: Schema.Literals(["worked", "cost"]),
    from: Schema.String,
    to: Schema.String,
    days: InsightOverview.fields.days,
  }),
  model: Schema.Struct({ cursor: Cursor }),
  message: Message,
}).make({
  init: () => ({ cursor: null }),
  update: { Pointed: ($, { cursor }) => $.evolve({ cursor }) },
  view: (h, { cursor }) => {
    const { days, measure } = h.props;
    const step = chartStep(h.props);
    const work = measure === "worked";
    const label = work ? "Time worked" : "Estimated API cost";
    const amounts = new Map<string, { value: number; unpriced: number }>();

    for (const day of days) {
      const start = step === "month" ? day.start.slice(0, 7) : day.start;
      const prior = amounts.get(start);
      amounts.set(start, {
        value: (prior?.value ?? 0) + (day[measure] ?? 0),
        unpriced: (prior?.unpriced ?? 0) + day.unpriced,
      });
    }

    const starts = slotStarts(h.props, step);
    const weekly = step === "day" && starts.length > 42;

    const slots = Array.chunksOf(starts, weekly ? 7 : 1).map((group) => {
      const start = group[0];
      const end = Array.lastNonEmpty(group);
      let value = 0;
      let unpriced = 0;

      for (const day of group) {
        const amount = amounts.get(day);
        value += amount?.value ?? 0;
        unpriced += amount?.unpriced ?? 0;
      }

      return { start, end, value, unpriced };
    });

    const count = slots.length;
    const peak = Math.max(...slots.map((slot) => slot.value));
    const index = cursor === null ? count - 1 : Math.min(count - 1, Math.floor(cursor * count));
    const slot = slots[index];
    const first = slots[0];
    const last = slots.at(-1);

    if (!slot || !first || !last || !peak) {
      return h.text("");
    }

    const formatted = work ? duration(slot.value) : amountText("cost", slot);

    const period = weekly
      ? describeDays({ from: slot.start, to: slot.end })
      : describeStart(slot.start);

    const detail = `${period} · ${formatted}`;

    return h.div
      .class(
        "relative min-w-0 flex-1 touch-pan-y rounded-sm outline-offset-4 outline-accent has-[:focus-visible]:outline-2",
      )
      .onMount(followPointer().pipe(Mount.map(point)))
      .children(
        h.svg
          .attr("aria-hidden", "true")
          .class("h-16 w-full border-b border-line")
          .children(
            slots.map(({ start, value }, position) => {
              const height = Math.max(value > 0 ? 0.04 : 0, value / peak);
              const active = cursor !== null && position === index;

              return h.svg
                .key(start)
                .attrs({ x: percent(position / count), width: percent(1 / count), height: "100%" })
                .children(
                  active &&
                    h.rect.attrs({ width: "100%", height: "100%" }).class("fill-fill-hover"),
                  h.rect
                    .attrs({ y: percent(1 - height), height: percent(height), rx: "1.5" })
                    .class(
                      "[width:min(76%,2.5rem)] [x:max(12%,calc(50%-1.25rem))] " +
                        (active ? "fill-ink" : work ? "fill-chart-6" : "fill-chart-1"),
                    ),
                );
            }),
          ),
        h.input
          .attrs({
            type: "range",
            min: "0",
            max: String(count - 1),
            step: "1",
            "aria-label": `${label} by ${weekly ? "week" : step}`,
            "aria-valuetext": detail,
          })
          .value(String(index))
          .on("focus", point(1))
          .on("blur", point(null))
          .on("input", ({ value }) => point((Number(value) + 0.5) / count))
          .class("pointer-events-none absolute inset-0 size-full opacity-0"),
        h.div
          .attr("aria-hidden", "true")
          .class("mt-1 flex min-h-5 flex-wrap items-center justify-between text-xs text-ink-muted")
          .children(
            cursor === null
              ? [h.span.children(shortStart(first.start)), h.span.children(shortStart(last.end))]
              : detail,
          ),
      );
  },
});
