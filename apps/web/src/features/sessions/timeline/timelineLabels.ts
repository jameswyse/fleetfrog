import { formatShortDuration } from "#/ui/formatDuration.ts";

import { compactNumber, describeCost, leastMoney, money } from "../../usage/usageLabels.ts";
import { describeCompaction } from "../stepLabels.ts";

import type { PromptTotals, ReplyStep } from "@fleetfrog/protocol/domain/history";

import type { TimelineRow } from "./timelineRows.ts";
import type { SplitPart } from "./timeSplit.ts";

type RowKind = TimelineRow["item"]["kind"];

export const rowColors = {
  reply: { swatch: "bg-chart-1", bar: "fill-chart-1 stroke-chart-1" },
  tool: { swatch: "bg-chart-3", bar: "fill-chart-3 stroke-chart-3" },
  subagent: { swatch: "bg-chart-2", bar: "fill-chart-2 stroke-chart-2" },
  compaction: { swatch: "bg-ink-muted", bar: "fill-ink-muted stroke-ink-muted" },
} satisfies Record<RowKind, { swatch: string; bar: string }>;

export const splitParts = [
  { part: "replies", label: "Replies", ...rowColors.reply },
  { part: "tools", label: "Tools", ...rowColors.tool },
  { part: "subagents", label: "Subagents", ...rowColors.subagent },
  {
    part: "unrecorded",
    label: "Nothing recorded",
    swatch: "bg-line",
    bar: "fill-line stroke-line",
  },
] as const satisfies ReadonlyArray<{
  part: SplitPart;
  label: string;
  swatch: string;
  bar: string;
}>;

export function rowName({ item }: TimelineRow) {
  switch (item.kind) {
    case "reply":
      return "Reply";
    case "tool":
      return item.name;
    case "subagent":
      return "Subagent";
    case "compaction":
      return "Compaction";

    default: {
      const _exhaustive: never = item;

      return _exhaustive;
    }
  }
}

export function rowSummary({ item }: TimelineRow) {
  switch (item.kind) {
    case "reply":
      return item.excerpt;
    case "tool":
      return item.summary;
    case "subagent":
      return item.run.title;
    case "compaction":
      return describeCompaction(item);

    default: {
      const _exhaustive: never = item;

      return _exhaustive;
    }
  }
}

export function durationOf({ start, end }: Pick<TimelineRow, "start" | "end">) {
  return start === null || end === null ? null : end - start;
}

export function describeStart({ start }: Pick<TimelineRow, "start">) {
  return start === null ? "Start time unknown" : `Starts ${formatShortDuration(start)} in`;
}

export function briefCost(cost: ReplyStep["cost"]) {
  if (cost === null || cost === "elsewhere") {
    return { figure: cost === null ? "Unknown" : "Elsewhere", minimum: false };
  }

  const { known, complete } = cost;

  return { figure: (complete ? money : leastMoney)(known), minimum: !complete };
}

export function costOf({ item }: TimelineRow) {
  switch (item.kind) {
    case "reply":
      return item.cost;
    case "tool":
    case "compaction":
      return undefined;
    case "subagent":
      return item.run.cost;

    default: {
      const _exhaustive: never = item;

      return _exhaustive;
    }
  }
}

function describeStepCost(cost: ReplyStep["cost"]) {
  if (cost === null) {
    return "Cost unknown";
  }

  return cost === "elsewhere"
    ? "Cost counted in another session"
    : describeCost(cost, { withSubagents: false });
}

function describeTokens({ tokens }: ReplyStep) {
  if (tokens === null) {
    return null;
  }

  const { input, cached, output } = tokens;
  const read = cached === 0 ? "" : ` (${compactNumber.format(cached)} from cache)`;

  return `${compactNumber.format(input)} tokens in${read}, ${compactNumber.format(output)} out`;
}

export function describeRow(row: TimelineRow) {
  const { item } = row;

  if (item.kind === "compaction") {
    return [describeStart(row)];
  }

  const duration = durationOf(row);

  return [
    describeStart(row),
    duration === null ? "Time taken unknown" : `Took ${formatShortDuration(duration)}`,
    ...(item.kind === "reply"
      ? [describeStepCost(item.cost), item.model, describeTokens(item)]
      : []),
    ...(item.kind === "subagent" ? [describeStepCost(item.run.cost)] : []),
  ].filter((fact) => fact !== null);
}

export function describePromptTotal({ duration, cost }: PromptTotals[number]) {
  const time = duration === null ? "Time unknown" : formatShortDuration(duration);

  if (cost === null) {
    return time;
  }

  const { figure, minimum } = briefCost(cost);

  return `${time} · ${figure}${minimum ? "+" : ""}`;
}
