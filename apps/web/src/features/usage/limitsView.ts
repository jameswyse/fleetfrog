import { Array, DateTime, Order } from "effect";

import { folderName } from "#/ui/folderName.ts";
import { formatDuration } from "#/ui/formatDuration.ts";

import type {
  AccountLimits,
  LimitCredits,
  LimitReset,
  LimitSpending,
  LimitsCheck,
  LimitWindow,
} from "@fleetfrog/protocol/domain/limits";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";

const hour = 60;
const day = 24 * hour;
const week = 7 * day;

const minuteMillis = 60 * 1000;
const hourMillis = hour * minuteMillis;
const dayMillis = day * minuteMillis;
const expiresSoonMillis = 2 * dayMillis;
const passedBeforePredicting = 0.1;

const weekdayFormat = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  hour: "numeric",
  minute: "2-digit",
});

const weekdayHourFormat = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  hour: "numeric",
  ...(!weekdayFormat.resolvedOptions().hour12 && { minute: "2-digit" }),
});

const dateFormat = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });

const longUnit = (unit: "minute" | "hour" | "day") =>
  new Intl.NumberFormat(undefined, { style: "unit", unit, unitDisplay: "long" });

const shortUnit = (unit: "minute" | "hour") =>
  new Intl.NumberFormat(undefined, { style: "unit", unit, unitDisplay: "short" });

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

function describeDay(at: DateTime.Utc, now: number, nearFormat = weekdayFormat) {
  const left = DateTime.toEpochMillis(at) - now;

  return (left < 6 * dayMillis ? nearFormat : dateFormat).format(DateTime.toDate(at));
}

export function describeReset({ resetsAt }: LimitWindow, now: number) {
  if (resetsAt === null) {
    return { over: false, text: null };
  }

  const left = DateTime.toEpochMillis(resetsAt) - now;

  if (left <= 0) {
    return { over: true, text: "Has reset" };
  }

  const when = left < dayMillis ? `in ${formatDuration(left)}` : describeDay(resetsAt, now);

  return { over: false, text: `Resets ${when}` };
}

export function paceWhenRead(
  { minutes, usedPercent, resetsAt }: LimitWindow,
  readAt: DateTime.Utc,
  now: number,
) {
  if (minutes === null || resetsAt === null || Math.round(usedPercent) >= 100) {
    return null;
  }

  const endsAt = DateTime.toEpochMillis(resetsAt);
  const length = minutes * minuteMillis;
  const startedAt = endsAt - length;
  const elapsed = DateTime.toEpochMillis(readAt) - startedAt;
  const passed = elapsed / length;

  if (endsAt <= now || !(passed > 0 && passed < 1)) {
    return null;
  }

  const ahead =
    passed >= passedBeforePredicting && Math.round(usedPercent) > Math.round(passed * 100);

  return {
    passed,
    runsOutAt: ahead ? DateTime.makeUnsafe(startedAt + elapsed / (usedPercent / 100)) : null,
  };
}

const estimates = [
  { from: hourMillis, step: hourMillis / 2, unit: hourMillis, format: shortUnit("hour") },
  {
    from: 10 * minuteMillis,
    step: 10 * minuteMillis,
    unit: minuteMillis,
    format: shortUnit("minute"),
  },
] as const;

export function describeRunOut(runsOutAt: DateTime.Utc, now: number, about: "about " | "~") {
  const left = DateTime.toEpochMillis(runsOutAt) - now;

  if (left <= 0) {
    return "May have run out";
  }

  if (left >= dayMillis) {
    const startOfHour = DateTime.toDate(runsOutAt).setMinutes(0, 0, 0);

    return `Runs out ${about}${describeDay(DateTime.makeUnsafe(startOfHour), now, weekdayHourFormat)}`;
  }

  const estimate = estimates.find(({ from }) => left >= from);

  if (estimate === undefined) {
    return "Runs out soon";
  }

  const { step, unit, format } = estimate;

  return `Runs out in ${about}${format.format((Math.floor(left / step) * step) / unit)}`;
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

export function describeSpending({ used, limit, currency }: LimitSpending) {
  const money = new Intl.NumberFormat(undefined, { style: "currency", currency });

  return {
    spent: money.format(used),
    note: limit === null ? "Pay as you go" : `Pay as you go, ${money.format(limit)} limit`,
  };
}

const soonestFirst = Order.mapInput(Order.Number, ({ expiresAt }: LimitReset) =>
  expiresAt === null ? Infinity : DateTime.toEpochMillis(expiresAt),
);

const countResets = (resets: readonly LimitReset[]) =>
  resets.reduce((total, { count }) => total + count, 0);

export function describeAvailableResets(resets: readonly LimitReset[], now: number) {
  const detailed = resets.filter(({ name, expiresAt }) => name !== null || expiresAt !== null);

  return {
    available: countResets(resets),
    undetailed: countResets(resets) - countResets(detailed),
    detailed: Array.sort(detailed, soonestFirst).map(({ name, expiresAt }) => ({
      name: name ?? "Reset",
      expiry: expiresAt && {
        soon: DateTime.toEpochMillis(expiresAt) - now < expiresSoonMillis,
        text: describeDay(expiresAt, now),
      },
    })),
  };
}

export function describeCheck(check: LimitsCheck, agent: string) {
  switch (check) {
    case "ready":
      return null;
    case "reading":
      return { short: "Checking…", full: `Checking ${agent}.` };
    case "failed":
      return { short: "Couldn’t check", full: `Couldn’t check ${agent}.` };
    case "machine-offline":
      return {
        short: "Machine offline",
        full: `Couldn’t check ${agent} because its machine is offline.`,
      };
    case "agent-outdated":
      return {
        short: "Agent out of date",
        full: `Update the FleetFrog agent to refresh ${agent}.`,
      };

    default: {
      const _exhaustive: never = check;

      return _exhaustive;
    }
  }
}

const isSameAccount = (left: AccountLimits, right: AccountLimits) =>
  left.tool === right.tool &&
  left.homes.some(({ machine, home }) =>
    right.homes.some((other) => other.machine === machine && other.home === home),
  );

export function refreshOutcomes(
  before: readonly AccountLimits[],
  after: readonly AccountLimits[],
): readonly AccountLimits[] {
  return after.map((account) => {
    const fellBack = before.some(
      (earlier) =>
        isSameAccount(earlier, account) && DateTime.isGreaterThan(earlier.readAt, account.readAt),
    );

    return fellBack && account.check === "ready" ? { ...account, check: "failed" } : account;
  });
}

export function outcomeFor(account: AccountLimits, outcomes: readonly AccountLimits[]) {
  const outcome = outcomes.find(
    (refreshed) =>
      isSameAccount(refreshed, account) && DateTime.Equivalence(refreshed.readAt, account.readAt),
  );

  return outcome?.check ?? "ready";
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
