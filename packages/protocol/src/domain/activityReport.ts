import { Schema } from "effect";

import { Count } from "./count.ts";
import { HistoryTool, ordinal, ProjectId, SessionId, ToolCall, Usage } from "./history.ts";
import { MachineId } from "./machine.ts";
import { UsageRead } from "./usage.ts";

export const TurnGrouping = Schema.Literals(["agent", "project", "machine", "week", "day"]);
export type TurnGrouping = typeof TurnGrouping.Type;

export const CallGrouping = Schema.Literals(["tool", "program", "model", ...TurnGrouping.literals]);
export type CallGrouping = typeof CallGrouping.Type;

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

export const CallsRead = Schema.Struct({
  count: Schema.Literal("calls"),
  by: CallGrouping,
  split: Schema.optionalKey(CallGrouping),
  order: CallOrder,
  tool: Schema.optionalKey(ToolCall.fields.name),
  program: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[a-z0-9-]{1,32}$/))),
  model: Schema.optionalKey(Usage.fields.model),
  ...period,
});
export type CallsRead = typeof CallsRead.Type;

export const TurnsRead = Schema.Struct({
  count: Schema.Literal("turns"),
  by: TurnGrouping,
  split: Schema.optionalKey(TurnGrouping),
  ...period,
});
export type TurnsRead = typeof TurnsRead.Type;

export const ActivityRead = Schema.Union([CallsRead, TurnsRead]);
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

function grouped<Fields extends Schema.Struct.Fields>(counts: Schema.Struct<Fields>) {
  const group = {
    id: Schema.NullOr(Schema.String),
    ...counts.fields,
    example: Schema.NullOr(Schema.Struct({ session: SessionId, from: ordinal })),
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
