import { Array, DateTime, Order, Schema } from "effect";

import { agentNames } from "#/ui/agentNames.ts";
import { formatMinutes } from "#/ui/formatDuration.ts";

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

const minuteMillis = 60 * 1000;
const hourMillis = hour * minuteMillis;
const dayMillis = day * minuteMillis;
const expiresSoonMillis = 2 * dayMillis;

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

const shortUnit = (unit: "minute" | "hour") =>
  new Intl.NumberFormat(undefined, { style: "unit", unit, unitDisplay: "short" });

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

  if (left < minuteMillis) {
    return { over: false, text: "within a minute" };
  }

  const when = left < dayMillis ? `in ${formatMinutes(left)}` : describeDay(resetsAt, now);

  return { over: false, text: when };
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
    detailed: Array.sort(detailed, soonestFirst).map(({ name, expiresAt, count }) => ({
      count,
      name: name ?? "Reset",
      expiry: expiresAt && {
        at: expiresAt,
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

export const AccountState = Schema.Struct({
  key: Schema.String,
  readAt: Schema.DateTimeUtc,
  failed: Schema.Boolean,
  open: Schema.Boolean,
});

type AccountState = typeof AccountState.Type;

const homeOrder = Order.Struct({ machine: Order.String, home: Order.String });

export function accountRows(limits: readonly AccountLimits[], previous: readonly AccountState[]) {
  const byKey = new Map(previous.map((state, index) => [state.key, { ...state, index }]));

  const rows = limits.map((account) => {
    const { check, key, readAt } = account;
    const earlier = byKey.get(key);
    const fellBack = earlier !== undefined && DateTime.isGreaterThan(earlier.readAt, readAt);

    const failed =
      fellBack || check === "failed" || (check !== "ready" && earlier?.failed === true);

    const state = {
      key,
      readAt: fellBack ? earlier.readAt : readAt,
      failed,
      open: earlier?.open ?? false,
    };

    const current: AccountLimits = {
      ...account,
      homes: Array.sort(account.homes, homeOrder),
      check: failed && (check === "reading" || check === "ready") ? "failed" : check,
    };

    return { account: current, state, index: earlier?.index ?? previous.length };
  });

  return rows.toSorted((a, b) => a.index - b.index);
}

export function readingStatus(
  { check, readAt, tool }: AccountLimits,
  { now, hubUnavailable }: { readonly now: number; readonly hubUnavailable: boolean },
) {
  if (hubUnavailable) {
    return { muted: true, note: "Hub unavailable" };
  }

  const maxAge = tool === "grok-build" ? 2 * hourMillis : 20 * minuteMillis;
  const old = now - DateTime.toEpochMillis(readAt) >= maxAge;

  return {
    muted: old || (check !== "ready" && check !== "reading"),
    note: describeCheck(check, agentNames[tool])?.short ?? (old ? "Old reading" : null),
  };
}

export function machineNames(
  { homes }: AccountLimits,
  machineName: (machine: MachineId) => string,
) {
  return [...new Set(homes.map(({ machine }) => machineName(machine)))].join(", ");
}

function distinctFolder(home: string, others: readonly string[]) {
  const parts = home.split("/");

  for (let start = parts.length - 1; start > 0; start--) {
    const suffix = parts.slice(start).join("/");

    if (suffix && !others.some((other) => other.endsWith(`/${suffix}`))) {
      return suffix;
    }
  }

  return home;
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

  const machines = machineNames(account, machineName);
  const ambiguous = rivals.filter((other) => machineNames(other, machineName) === machines);

  if (ambiguous.length === 0) {
    return machines;
  }

  return account.homes
    .map(({ machine, home }) => {
      const others = ambiguous.flatMap((other) =>
        other.homes.filter((place) => place.machine === machine).map((place) => place.home),
      );

      return `${machineName(machine)} ${distinctFolder(home, others)}`;
    })
    .join(", ");
}
