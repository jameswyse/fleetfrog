import { Array, DateTime, Order } from "effect";

import { folderName } from "#/ui/folderName.ts";
import { formatDuration } from "#/ui/formatDuration.ts";

import type {
  AccountLimits,
  LimitCredits,
  LimitReset,
  LimitWindow,
} from "@fleetfrog/protocol/domain/limits";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";

const hour = 60;
const day = 24 * hour;
const week = 7 * day;

const dayMillis = day * 60 * 1000;
const expiresSoonMillis = 2 * dayMillis;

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

function describeMoment(at: DateTime.Utc, now: number) {
  const left = DateTime.toEpochMillis(at) - now;

  if (left < dayMillis) {
    return `in ${formatDuration(left)}`;
  }

  return (left < 6 * dayMillis ? weekdayFormat : dateFormat).format(DateTime.toDate(at));
}

export function describeReset({ resetsAt }: LimitWindow, now: number) {
  if (resetsAt === null) {
    return { over: false, text: null };
  }

  return DateTime.toEpochMillis(resetsAt) <= now
    ? { over: true, text: "Has reset" }
    : { over: false, text: `Resets ${describeMoment(resetsAt, now)}` };
}

const wholeCredits = new Intl.NumberFormat(undefined, {
  maximumFractionDigits: 0,
  roundingMode: "floor",
});

export function describeBalance({ balance, unlimited }: LimitCredits) {
  if (unlimited) {
    return "Unlimited";
  }

  if (balance === null) {
    return "Available";
  }

  return balance > 0 && balance < 1 ? "<1" : wholeCredits.format(balance);
}

const soonestFirst = Order.mapInput(Order.Number, ({ expiresAt }: LimitReset) =>
  expiresAt === null ? Infinity : DateTime.toEpochMillis(expiresAt),
);

export function describeResets(resets: readonly LimitReset[], now: number) {
  const detailed = resets.filter(({ name, expiresAt }) => name !== null || expiresAt !== null);

  const kinds = Object.entries(
    Array.groupBy(Array.sort(detailed, soonestFirst), ({ name }) => name ?? "Reset"),
  );

  return {
    available: resets.reduce((total, { count }) => total + count, 0),
    kinds: kinds.map(([name, ofKind]) => ({
      name,
      expiries: ofKind.flatMap(({ expiresAt }) =>
        expiresAt === null
          ? []
          : [
              {
                soon: DateTime.toEpochMillis(expiresAt) - now < expiresSoonMillis,
                text: describeMoment(expiresAt, now),
              },
            ],
      ),
    })),
  };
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
