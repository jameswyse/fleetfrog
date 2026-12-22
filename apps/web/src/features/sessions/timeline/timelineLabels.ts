import { formatShortDuration } from "#/ui/formatDuration.ts";

import { compactNumber, describeCost, money } from "../../usage/usageLabels.ts";

import type { PromptTotals, ReplyStep, SessionCost } from "@fleetfrog/protocol/domain/history";

import type { TimelineRow } from "./timelineRows.ts";
import type { SplitPart } from "./timeSplit.ts";

type RowKind = TimelineRow["item"]["kind"];

export const rowColors = {
  reply: { swatch: "bg-chart-1", bar: "fill-chart-1 stroke-chart-1" },
  tool: { swatch: "bg-chart-3", bar: "fill-chart-3 stroke-chart-3" },
  subagent: { swatch: "bg-chart-2", bar: "fill-chart-2 stroke-chart-2" },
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

function replyCost({ cost }: ReplyStep) {
  return cost === null ? "Unknown" : cost === "elsewhere" ? "Elsewhere" : money(cost);
}

function runCost(cost: SessionCost | null) {
  return cost === null ? "Unknown" : money(cost.known) + (cost.complete ? "" : "+");
}

export function shortCost({ item }: TimelineRow) {
  switch (item.kind) {
    case "reply":
      return replyCost(item);
    case "tool":
      return null;
    case "subagent":
      return runCost(item.run.cost);

    default: {
      const _exhaustive: never = item;

      return _exhaustive;
    }
  }
}

function describeReplyCost({ cost }: ReplyStep) {
  if (cost === null) {
    return "Cost unknown";
  }

  return cost === "elsewhere"
    ? "Cost counted in another session"
    : describeCost({ known: cost, complete: true }, { withSubagents: false });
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
  const duration = durationOf(row);

  return [
    describeStart(row),
    duration === null ? "Time taken unknown" : `Took ${formatShortDuration(duration)}`,
    ...(item.kind === "reply" ? [describeReplyCost(item), item.model, describeTokens(item)] : []),
    ...(item.kind === "subagent"
      ? [
          item.run.cost === null
            ? "Cost unknown"
            : describeCost(item.run.cost, { withSubagents: false }),
        ]
      : []),
  ].filter((fact) => fact !== null);
}

export function describePromptTotal({ duration, cost }: PromptTotals[number]) {
  return [
    duration === null ? "Time unknown" : formatShortDuration(duration),
    ...(cost === null ? [] : [runCost(cost)]),
  ].join(" · ");
}

export function describeFailedTool(exitCode: number | null) {
  return exitCode === null ? "Failed" : `Failed with exit code ${exitCode}`;
}
