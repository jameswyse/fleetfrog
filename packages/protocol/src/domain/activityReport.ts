import { Schema, Struct } from "effect";

import { replyName } from "#replyName";

import { Count } from "./count.ts";
import {
  HistoryTool,
  HistoryToolName,
  datedMatchCursor,
  ordinal,
  phrase,
  ProjectId,
  SessionId,
  SessionSource,
  ToolCall,
  ToolFailure,
  Usage,
} from "./history.ts";
import { MachineId } from "./machine.ts";
import { UsageRead } from "./usage.ts";

export const TurnGrouping = Schema.Literals(["agent", "project", "machine", "week", "day"]);
export type TurnGrouping = typeof TurnGrouping.Type;

export const CallGrouping = Schema.Literals([
  "tool",
  "program",
  "model",
  "reason",
  ...TurnGrouping.literals,
]);
export type CallGrouping = typeof CallGrouping.Type;

export const FailureReason = Schema.Literals([
  "missing-command",
  "wrong-path",
  "no-access",
  "refused",
  "timed-out",
  "cancelled",
  "network",
  "wrong-arguments",
  "edit-mismatch",
  "failed-tests",
  "failed-check",
  "script-error",
  "nothing-found",
]);
export type FailureReason = typeof FailureReason.Type;

export const CallOrder = Schema.Literals([
  "calls",
  "failed",
  "timedOut",
  "denied",
  "cancelled",
  "repeated",
  "unknown",
]);
export type CallOrder = typeof CallOrder.Type;

const { from, to, timeZone } = UsageRead.fields;

const period = {
  from,
  to,
  timeZone,
  project: Schema.optionalKey(Schema.NullOr(ProjectId)),
  machine: Schema.optionalKey(MachineId),
  agent: Schema.optionalKey(HistoryTool),
  limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 25 })),
};

const callFilters = {
  tool: Schema.optionalKey(ToolCall.fields.name),
  program: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(/^[a-z0-9-]{1,32}( [a-z0-9-]{1,32})?$/)),
  ),
  model: Schema.optionalKey(Usage.fields.model),
  ...period,
};

export const CallsRead = Schema.Struct({
  count: Schema.Literal("calls"),
  by: CallGrouping,
  split: Schema.optionalKey(CallGrouping),
  order: CallOrder,
  ...callFilters,
});
export type CallsRead = typeof CallsRead.Type;

export const TurnsRead = Schema.Struct({
  count: Schema.Literal("turns"),
  by: TurnGrouping,
  split: Schema.optionalKey(TurnGrouping),
  ...period,
});
export type TurnsRead = typeof TurnsRead.Type;

export const ActivityRead = Schema.Union([CallsRead, TurnsRead]).check(
  Schema.makeFilter(({ by, split }) => split !== by, { expected: "split to differ from by" }),
);
export type ActivityRead = typeof ActivityRead.Type;

const CallCounts = Schema.Struct({
  calls: Count,
  failed: Count,
  timedOut: Count,
  denied: Count,
  cancelled: Count,
  unknown: Count,
  repeated: Count,
  failureRate: Schema.NullOr(Schema.Finite),
});

const TurnCounts = Schema.Struct({
  turns: Count,
  finished: Count,
  interrupted: Count,
  failed: Count,
  unknown: Count,
  compactions: Schema.NullOr(
    Schema.Struct({
      count: Count,
      automatic: Count,
      requested: Count,
      conversations: Count,
      compacted: Count,
      next: Schema.Struct({
        finished: Count,
        interrupted: Count,
        failed: Count,
        unknown: Count,
        none: Count,
      }),
    }),
  ),
});

export const ActivityExample = Schema.Struct({
  session: SessionId,
  from: ordinal,
  numbering: SessionSource.fields.numbering,
});
export type ActivityExample = typeof ActivityExample.Type;

function grouped<Fields extends Schema.Struct.Fields>(counts: Schema.Struct<Fields>) {
  const group = {
    id: Schema.NullOr(Schema.String),
    ...counts.fields,
    example: Schema.NullOr(ActivityExample),
  };

  return {
    total: counts,
    groups: Schema.Array(
      Schema.Struct({
        ...group,
        parts: Schema.optionalKey(Schema.Array(Schema.Struct(group))),
        more: Schema.optionalKey(Count),
      }),
    ),
    more: Count,
    uncounted: Count,
  };
}

export const CallsReport = Schema.Struct({
  count: Schema.Literal("calls"),
  ...grouped(CallCounts),
});
export type CallsReport = typeof CallsReport.Type;

export const TurnsReport = Schema.Struct({
  count: Schema.Literal("turns"),
  ...grouped(TurnCounts),
});
export type TurnsReport = typeof TurnsReport.Type;

export const ActivityReport = Schema.Union([CallsReport, TurnsReport]);
export type ActivityReport = typeof ActivityReport.Type;

export const FailedCallsRead = Schema.Struct({
  outcome: Schema.optionalKey(ToolFailure.fields.outcome),
  reason: Schema.optionalKey(FailureReason),
  text: Schema.optionalKey(phrase),
  before: Schema.optionalKey(datedMatchCursor),
  ...callFilters,
});
export type FailedCallsRead = typeof FailedCallsRead.Type;

const FailedCall = Schema.Struct({
  session: SessionId,
  title: Schema.NullOr(Schema.String),
  agent: HistoryToolName,
  project: Schema.NullOr(ProjectId),
  machine: Schema.String,
  ordinal,
  numbering: SessionSource.fields.numbering,
  at: Schema.String,
  model: Usage.fields.model,
  tool: ToolCall.fields.name,
  programs: Schema.Array(Schema.String),
  input: Schema.String,
  outcome: ToolFailure.fields.outcome,
  exitCode: ToolFailure.fields.exitCode,
  durationMs: Schema.optionalKey(Count),
  error: Schema.NullOr(Schema.String),
  output: Schema.NullOr(Schema.String),
  reason: Schema.optionalKey(Schema.NullOr(replyName(FailureReason))),
});

const ReasonCount = Schema.Struct({
  reason: Schema.NullOr(replyName(FailureReason)),
  calls: Count,
  example: FailedCall.mapFields(
    Struct.pick(["session", "numbering", "ordinal", "tool", "input", "output"]),
  ),
});

export const FailedCalls = Schema.Struct({
  calls: Schema.Array(FailedCall),
  reasons: Schema.optionalKey(Schema.Array(ReasonCount)),
  before: Schema.NullOr(datedMatchCursor),
  uncounted: Count,
});
export type FailedCalls = typeof FailedCalls.Type;
