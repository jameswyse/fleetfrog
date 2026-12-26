import { plural } from "#/ui/plural.ts";

import { agentName, percent, shortMoney, UsageAgentIcon } from "../usage/usageLabels.ts";
import { ComparisonTable } from "./ComparisonTable.ts";
import { change, duration, example, missing, sampleSize } from "./measures.ts";

import type { Html } from "effect/ui/html";

import type { InsightPeriod, ModelInsight, ToolInsight } from "@fleetfrog/protocol/domain/insights";

type Row = ToolInsight | ModelInsight;
type Sort = "duration" | "count" | "failed";
type Section = "models" | "tools";

const points = new Intl.NumberFormat(undefined, {
  signDisplay: "exceptZero",
  maximumFractionDigits: 1,
});

function failures({ known, failed }: Row) {
  if (known === 0) {
    return missing;
  }

  if (known < sampleSize) {
    return `${failed} of ${known}`;
  }

  return failed > 0 && failed / known < 0.001 ? "<0.1%" : percent.format(failed / known);
}

const nameOf = (row: Row) => ("tool" in row ? row.tool : (row.model ?? "Mixed or unknown"));
const keyOf = (row: Row) => JSON.stringify([row.agent, nameOf(row)]);

function toolOrder(row: ToolInsight, by: Sort) {
  if (by === "duration") {
    return row.timed >= sampleSize ? row.duration : null;
  }

  if (by === "failed") {
    return row.known >= sampleSize ? row.failed : null;
  }

  return row.count;
}

export function Comparisons<M>(
  h: Html.H<M>,
  model: {
    current: InsightPeriod;
    previous: InsightPeriod;
    tools: boolean;
    models: boolean;
    order: Sort;
    onSort: (by: Sort) => M;
    onToggle: (section: Section) => M;
  },
) {
  const { current, previous } = model;

  const tools = current.tools.toSorted(
    (a, b) =>
      (toolOrder(b, model.order) ?? -1) - (toolOrder(a, model.order) ?? -1) ||
      b.count - a.count ||
      keyOf(a).localeCompare(keyOf(b)),
  );

  const models = current.models.toSorted(
    (a, b) => b.count - a.count || keyOf(a).localeCompare(keyOf(b)),
  );

  const metric = (
    label: string,
    value: ReturnType<typeof example<M>>,
    detail: string | null = null,
    delta: ReturnType<typeof example<M>> | null = null,
  ) =>
    h.div
      .class("flex flex-col sm:justify-center sm:items-end")
      .children(
        h.span.class("text-xs text-ink-muted sm:sr-only").children(label),
        h.span.class("inline-flex min-h-7 items-center font-medium").children(value),
        delta && h.span.class("text-xs text-ink-muted").children(delta),
        detail && h.span.class("text-xs text-ink-muted").children(detail),
      );

  const priorTools = new Map(previous.tools.map((item) => [keyOf(item), item]));
  const priorModels = new Map(previous.models.map((item) => [keyOf(item), item]));

  function failureMetric(item: Row, prior: Row | undefined, label: string) {
    const failed = example(h, failures(item), item.failure, `Open the latest failure for ${label}`);
    const enough = item.known >= sampleSize;

    const detail = enough
      ? `${item.failed.toLocaleString()} of ${item.known.toLocaleString()}`
      : null;

    const delta =
      enough && prior && prior.known >= sampleSize
        ? `${points.format(100 * (item.failed / item.known - prior.failed / prior.known))} pp`
        : null;

    return metric(
      "Failed",
      failed,
      detail,
      delta && prior && item.failed === 0
        ? example(
            h,
            delta,
            prior.failure,
            `Open the latest failure for ${label} in the previous period`,
          )
        : delta,
    );
  }

  function toolMetrics(item: ToolInsight, label: string) {
    const prior = priorTools.get(keyOf(item));

    const delta =
      item.timed >= sampleSize && prior && prior.timed >= sampleSize
        ? change(item.duration, prior.duration)
        : null;

    return [
      metric(
        "Total time",
        example(h, duration(item.duration), item.longest, `Open the longest call for ${label}`),
        delta,
      ),
      metric("Median", duration(item.median)),
      failureMetric(item, prior, label),
    ];
  }

  function modelMetrics(item: ModelInsight, label: string) {
    const prior = priorModels.get(keyOf(item));

    const delta =
      item.timed >= sampleSize && prior && prior.timed >= sampleSize
        ? change(item.median, prior.median)
        : null;

    const costDelta =
      item.priced >= sampleSize && prior && prior.priced >= sampleSize
        ? change(item.cost, prior.cost)
        : null;

    const coverage =
      item.priced > 0 && item.priced !== item.count
        ? `${item.priced.toLocaleString()} priced`
        : null;

    const cost = example(
      h,
      item.cost === null ? missing : shortMoney(item.cost),
      item.costliest,
      `Open the most expensive prompt for ${label}`,
    );

    return [
      metric(
        "Median time",
        example(
          h,
          duration(item.median),
          item.longest,
          `Open the longest finished turn for ${label}`,
        ),
        delta,
      ),
      failureMetric(item, prior, label),
      metric("Cost / prompt", cost, coverage, costDelta),
    ];
  }

  function row(item: Row) {
    const name = nameOf(item);
    const agent = agentName(item.agent);
    const label = `${name} with ${agent}`;
    const tool = "tool" in item;
    const coverage = item.timed !== item.count ? `${item.timed.toLocaleString()} timed` : null;

    return h.li
      .key(keyOf(item))
      .class(
        "grid grid-cols-3 @max-[17rem]:grid-cols-1 gap-x-1 sm:gap-x-5 gap-y-2 border-t border-line px-4 py-3 sm:grid-cols-subgrid sm:col-span-full sm:items-center",
      )
      .children(
        h.div
          .class(
            "col-span-full flex min-w-0 @max-[17rem]:flex-wrap items-center gap-2 sm:col-span-1",
          )
          .children(
            UsageAgentIcon(h, item.agent, "size-5 shrink-0"),
            h.div
              .class("min-w-0")
              .children(
                h.h3.class("font-medium wrap-anywhere").children(name),
                h.p
                  .class("text-xs text-ink-muted")
                  .children(
                    agent,
                    tool &&
                      item.noMatch > 0 &&
                      ` · ${plural(item.noMatch, "empty search", "empty searches")}`,
                  ),
              ),
            h.span
              .class("ms-auto shrink-0 text-ink-muted sm:hidden")
              .children(plural(item.count, tool ? "call" : "turn")),
          ),
        h.div
          .class("max-sm:hidden")
          .children(metric(tool ? "Calls" : "Turns", item.count.toLocaleString(), coverage)),
        tool ? toolMetrics(item, label) : modelMetrics(item, label),
        coverage &&
          h.span.class("col-span-full text-xs text-ink-muted sm:hidden").children(coverage),
      );
  }

  function comparison(section: Section, rows: readonly Row[]) {
    const tool = section === "tools";
    const all = model[section];
    const title = tool ? "Tool calls" : "Models";

    const sparse = rows.findIndex(
      (item) => "tool" in item && toolOrder(item, model.order) === null,
    );

    const items = (from: number, to: number) =>
      rows.slice(from, to).flatMap((item, index) => [
        from + index === sparse &&
          h.li
            .key("small-samples")
            .class(
              "col-span-full border-t border-line bg-surface-raised px-4 py-2 text-xs text-ink-muted",
            )
            .children(
              model.order === "failed"
                ? "Fewer than 10 known outcomes, by calls"
                : "Fewer than 10 timed calls, by calls",
            ),
        row(item),
      ]);

    const sort = (label: string, by: Sort) => ({
      label,
      active: model.order === by,
      message: model.onSort(by),
    });

    return ComparisonTable(h, {
      title,
      item: tool ? "Tool" : "Model",
      columns: tool
        ? ["Calls", "Total time", "Median", "Failed"]
        : ["Turns", "Median time", "Failed", "Cost / prompt"],
      count: rows.length,
      items,
      all,
      onToggle: model.onToggle(section),
      ...(tool && {
        sort: [sort("Time", "duration"), sort("Calls", "count"), sort("Failed", "failed")],
      }),
      empty: tool ? "No tool calls in this period." : "No turns in this period.",
      note: tool
        ? "Calls can overlap and include approval time."
        : "Finished turns include tools. Costs use estimated API prices.",
    });
  }

  return h.div
    .class("grid grid-cols-1 items-start gap-4 xl:grid-cols-2")
    .children(comparison("tools", tools), comparison("models", models));
}
