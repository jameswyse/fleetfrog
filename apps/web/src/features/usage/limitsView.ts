import { DateTime } from "effect";

import { folderName } from "#/ui/folderName.ts";
import { formatDuration } from "#/ui/formatDuration.ts";

import type { AccountLimits, LimitWindow } from "@fleetfrog/protocol/domain/limits";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";

const hour = 60;
const day = 24 * hour;
const week = 7 * day;

const dayMillis = day * 60 * 1000;

const weekdayFormat = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  hour: "numeric",
  minute: "2-digit",
});

const dateFormat = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });

const longUnit = (unit: "minute" | "hour" | "day") =>
  new Intl.NumberFormat(undefined, { style: "unit", unit, unitDisplay: "long" });

const lengths = [
  { minutes: day, format: longUnit("day") },
  { minutes: hour, format: longUnit("hour") },
  { minutes: 1, format: longUnit("minute") },
] as const;

function describeLength(minutes: number) {
  if (minutes === week) {
    return "Week";
  }

  const unit = lengths.find((length) => minutes % length.minutes === 0);

  return unit ? unit.format.format(minutes / unit.minutes) : null;
}

export function describeWindow({ minutes, name }: LimitWindow) {
  const length = minutes === null ? null : describeLength(minutes);

  return [length, name].filter((part) => part !== null).join(", ") || "Limit";
}

export function describeReset({ resetsAt }: LimitWindow, now: number) {
  if (resetsAt === null) {
    return { over: false, text: null };
  }

  const left = DateTime.toEpochMillis(resetsAt) - now;

  if (left <= 0) {
    return { over: true, text: "Has reset" };
  }

  if (left < dayMillis) {
    return { over: false, text: `Resets in ${formatDuration(left)}` };
  }

  const format = left < 6 * dayMillis ? weekdayFormat : dateFormat;

  return { over: false, text: `Resets ${format.format(DateTime.toDate(resetsAt))}` };
}

export function describePlan(plan: string) {
  const words = plan.replaceAll("_", " ");

  return words.charAt(0).toUpperCase() + words.slice(1);
}

function describePlaces(
  { homes }: AccountLimits,
  machineName: (machine: MachineId) => string,
  withFolder: boolean,
) {
  const places = homes.map(({ machine, home }) =>
    withFolder ? `${machineName(machine)} ${folderName(home)}` : machineName(machine),
  );

  return [...new Set(places)].join(", ");
}

export function tellApart(
  account: AccountLimits,
  accounts: readonly AccountLimits[],
  machineName: (machine: MachineId) => string,
) {
  const rivals = accounts.filter((other) => other !== account && other.tool === account.tool);

  if (rivals.length === 0) {
    return null;
  }

  const machines = describePlaces(account, machineName, false);

  const ambiguous = rivals.some((other) => describePlaces(other, machineName, false) === machines);

  return ambiguous ? describePlaces(account, machineName, true) : machines;
}
