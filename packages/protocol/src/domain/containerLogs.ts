import { Redacted, Schema } from "effect";

import { quotedPermission } from "./agentSettings.ts";
import { MachineId } from "./machine.ts";

export const LogQuery = Schema.Struct({
  machine: MachineId,
  container: Schema.NonEmptyString,
  lines: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 }))),
  since: Schema.optionalKey(Schema.NonEmptyString),
});
export type LogQuery = typeof LogQuery.Type;

export const LogWindow = Schema.Struct({
  container: Schema.NonEmptyString,
  lines: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 })),
  since: Schema.NullOr(Schema.String),
  until: Schema.NullOr(Schema.String),
});
export type LogWindow = typeof LogWindow.Type;

export const LogEntry = Schema.Struct({
  at: Schema.String.check(
    Schema.isMaxLength(40),
    Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/u),
    Schema.makeFilter((value) => Number.isFinite(Date.parse(value))),
  ),
  stderr: Schema.Boolean,
  text: Schema.String.check(Schema.isMaxLength(32768)),
});
export type LogEntry = typeof LogEntry.Type;

export const LogOverlap = Schema.Struct({
  tail: LogEntry.fields.at,
  rows: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 499 })),
});

export type LogCursor = { readonly since?: string; readonly overlap?: typeof LogOverlap.Type };

const timestamp = (at: string) => at.slice(0, 19) + at.slice(20, -1).padEnd(9, "0");

export function advanceLogCursor(cursor: LogCursor, entries: readonly LogEntry[]): LogCursor {
  const last = entries.at(-1);

  if (!last) {
    return cursor;
  }

  let rows = cursor.overlap?.rows ?? 0;
  const peakInWindow = rows + entries.length < 500;
  let latest = peakInWindow && cursor.since ? cursor.since : last.at;

  for (const { at } of entries) {
    if (timestamp(at) >= timestamp(latest)) {
      latest = at;
      rows = 0;
    } else {
      rows++;
    }
  }

  return rows ? { since: latest, overlap: { tail: last.at, rows } } : { since: latest };
}

export const AgentLogPage = Schema.Struct({
  entries: Schema.RedactedFromValue(Schema.Array(LogEntry).check(Schema.isMaxLength(500))),
  limited: Schema.Boolean,
  running: Schema.Boolean,
  problem: Schema.NullOr(
    Schema.Literals(["Denied", "Missing", "Unavailable", "Busy", "Timeout", "Invalid"]),
  ),
});

export const LogPage = Schema.Struct({
  ...AgentLogPage.fields,
  problem: Schema.Union([AgentLogPage.fields.problem, Schema.Literals(["Update", "Interrupted"])]),
});
export type LogPage = typeof LogPage.Type;

export const logProblem = (problem: NonNullable<LogPage["problem"]>): LogPage => ({
  entries: Redacted.make([]),
  limited: false,
  running: false,
  problem,
});

export const logProblems = {
  Denied: `To read logs, turn on ${quotedPermission("container-control")} on the machine and let this client control containers.`,
  Missing: "This container is no longer available.",
  Unavailable:
    "Docker couldn't read these logs. Check the container's logging driver on the machine.",
  Busy: "Too many log requests. Try again shortly.",
  Interrupted: "The connection to the machine was interrupted.",
  Timeout: "The machine didn't respond. Check its connection.",
  Update: "Update the agent to read container logs.",
  Invalid: "Choose 1 to 500 lines and a valid date and time.",
} as const;
