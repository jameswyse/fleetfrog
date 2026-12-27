import { CircleX } from "lucide";

import { formatShortDuration } from "#/ui/formatDuration.ts";
import { Icon } from "#/ui/Icon.ts";

import { compactNumber } from "../usage/usageLabels.ts";

import type { Html } from "effect/ui/html";

import type { Compaction, ToolFailure } from "@fleetfrog/protocol/domain/history";

const failureNames = {
  failed: "Failed",
  denied: "Denied",
  cancelled: "Cancelled",
  "timed-out": "Timed out",
} satisfies Record<ToolFailure["outcome"], string>;

export function describeToolFailure({ outcome, exitCode }: ToolFailure) {
  const name = failureNames[outcome];

  return exitCode === null ? name : `${name} with exit code ${exitCode}`;
}

function failureMark<M>(h: Html.H<M>, label: string) {
  return h.span
    .key("failure")
    .class("inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-danger")
    .children(Icon(h, CircleX, "size-3.5"), label);
}

export function toolFailureMark<M>(h: Html.H<M>, { outcome, durationMs }: ToolFailure) {
  const label = failureNames[outcome];

  return failureMark(
    h,
    durationMs === undefined
      ? label
      : `${label} after ${formatShortDuration(durationMs, "narrow")}`,
  );
}

export function failedCallsMark<M>(h: Html.H<M>, count: number) {
  return failureMark(h, `${count.toLocaleString()} failed`);
}

export function describeCompaction({ before, after }: Compaction) {
  if (before === undefined) {
    return null;
  }

  return after === undefined
    ? `from ${compactNumber.format(before)} tokens`
    : `from ${compactNumber.format(before)} to ${compactNumber.format(after)} tokens`;
}
