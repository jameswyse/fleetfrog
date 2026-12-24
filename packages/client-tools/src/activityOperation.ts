import { DateTime, Effect, Schema, Struct } from "effect";

import {
  ActivityRead,
  CallGrouping,
  CallOrder,
  CallsRead,
} from "@fleetfrog/protocol/domain/activityReport";
import { addDays, calendarDay } from "@fleetfrog/protocol/domain/calendarDay";

import { invalidArguments } from "./clientFailure.ts";
import {
  dayFields,
  defaultLimit,
  machineFilter,
  operation,
  readNames,
  requestResult,
} from "./operation.ts";

const decodeRead = Schema.decodeUnknownEffect(ActivityRead, {
  errors: "all",
  onExcessProperty: "error",
});

export const activityOperation = operation(
  "history-activity",
  [],
  "Count how agents work: what fails, times out, is denied or is repeated, and how agents and models compare. Covers permitted sessions from one day to another, both included, or the last 30 days. count calls, the default, groups tool calls by tool, most failed first. split divides each group again, such as by week for a trend. Grouping by program covers only shell commands: other is a program FleetFrog doesn't recognise, and several is a command that ran more than one. A search that finds nothing can count as failed, because its command exits with an error code. failureRate is failed plus timedOut, out of the calls with a known outcome, so give unknown with any rate. One Codex call can run a whole script, so compare agents with care. repeated counts calls with the same input as an earlier one in that session, when the last such run is known not to have succeeded. count turns shows how turns ended, grouped by agent unless you set by. For turns, by and split take only agent, project, machine, week or day, and order, tool, program and model are refused. compactions counts context compactions, and is null for agents that don't record them. Of the conversations there, compacted had one or more, and next is how the turn that carried on after each compaction ended. A copied call, turn or compaction counts once. more is how many groups were left out. uncounted is how many sessions were left out because the hub or their agent hasn't read them yet. Pass an example's session and from to history-session to read it.",
  Schema.Struct({
    count: Schema.optionalKey(Schema.Literals(["calls", "turns"])),
    by: Schema.optionalKey(CallGrouping),
    split: Schema.optionalKey(CallGrouping),
    order: Schema.optionalKey(CallOrder),
    ...Struct.pick(CallsRead.fields, ["project", "agent", "model", "tool", "program"]),
    machine: machineFilter,
    ...dayFields,
    limit: Schema.optionalKey(CallsRead.fields.limit),
  }),
  Effect.fnUntraced(function* (client, input) {
    const { count = "calls", timeZone = DateTime.zoneMakeLocal() } = input;
    const { to = calendarDay(yield* DateTime.now, timeZone) } = input;

    const read = yield* decodeRead({
      from: addDays(to, -29),
      by: count === "calls" ? "tool" : "agent",
      ...(count === "calls" && { order: "failed" }),
      limit: defaultLimit,
      ...input,
      count,
      timeZone: timeZone.id,
      to,
    }).pipe(Effect.mapError(invalidArguments));

    const { report, names } = yield* Effect.all(
      { report: client("Activity", read), names: readNames(client, input.project) },
      { concurrency: 2 },
    ).pipe(requestResult);

    const nameOf = (grouping: CallGrouping | undefined, id: string | null) => {
      if (grouping === "project") {
        return { name: names({ project: id, machine: null }).projectName };
      }

      return grouping === "machine"
        ? { name: names({ project: null, machine: id }).machineName }
        : {};
    };

    return {
      ...report,
      groups: report.groups.map(({ parts, ...group }) => ({
        ...nameOf(read.by, group.id),
        ...group,
        ...(parts && {
          parts: parts.map((part) => ({ ...nameOf(read.split, part.id), ...part })),
        }),
      })),
    };
  }),
);
