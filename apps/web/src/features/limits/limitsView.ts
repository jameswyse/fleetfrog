import { Array, DateTime, Order, Schema } from "effect";

import { agentNames } from "#/ui/agentNames.ts";
import { plural } from "#/ui/plural.ts";
import { isOldReading } from "@fleetfrog/protocol/domain/limits";
import { limitWindowName } from "@fleetfrog/protocol/domain/limitWindowName";

import type {
  AccountLimits,
  LimitCredits,
  LimitReset,
  LimitSpending,
  LimitsCheck,
  LimitWindow,
  PastReset,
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
    return { over: false, text: "Resets now" };
  }

  if (left >= dayMillis) {
    return { over: false, text: `Resets ${describeDay(resetsAt, now)}` };
  }

  const minutes = Math.floor(left / minuteMillis);
  const hours = Math.floor(minutes / hour);
  const rest = minutes % hour;

  const duration = [hours && plural(hours, "hour"), rest && plural(rest, "minute")]
    .filter(Boolean)
    .join(" ");

  return { over: false, text: `Resets in ${duration}` };
}

export function describeLeft({ usedPercent }: Pick<LimitWindow, "usedPercent">) {
  const left = Math.max(0, 100 - usedPercent);

  return { left, text: left > 0 && left < 1 ? "<1%" : `${Math.floor(left)}%` };
}

const resetDayFormat = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  day: "numeric",
  month: "short",
});

const longestExactGapMillis = 2 * hourMillis;

function describeEarly({ dueAt, lastReadAt, noticedAt }: PastReset) {
  const noticed = DateTime.toEpochMillis(noticedAt);
  const early = dueAt === null ? 0 : DateTime.toEpochMillis(dueAt) - noticed;

  if (early <= 0 || noticed - DateTime.toEpochMillis(lastReadAt) > longestExactGapMillis) {
    return "Early";
  }

  const { millis, unit } = [
    { millis: dayMillis, unit: "day" },
    { millis: hourMillis, unit: "hour" },
  ].find((size) => early >= size.millis) ?? { millis: minuteMillis, unit: "minute" };

  return `${plural(Math.round(early / millis), unit)} early`;
}

export function describePastReset(reset: PastReset) {
  const { kind, dueAt, lastReadAt, noticedAt, limits } = reset;

  const happened =
    kind === "scheduled" && dueAt !== null
      ? resetDayFormat.format(DateTime.toDate(dueAt))
      : resetDayFormat.formatRange(DateTime.toDate(lastReadAt), DateTime.toDate(noticedAt));

  const timing =
    kind === "early" ? describeEarly(reset) : kind === "saved" ? "Saved reset used" : null;

  const left = limits.map((limit, index) => {
    const name = limit.minutes === 7 * day ? limit.name : limitWindowName(limit);

    return [name, describeLeft(limit).text, index === 0 && "left"].filter(Boolean).join(" ");
  });

  return { day: happened, timing, left };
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

export function describeRunOut(runsOutAt: DateTime.Utc, now: number) {
  const left = DateTime.toEpochMillis(runsOutAt) - now;

  if (left <= 0) {
    return "May have run out";
  }

  if (left >= dayMillis) {
    const startOfHour = DateTime.toDate(runsOutAt).setMinutes(0, 0, 0);

    return `Runs out about ${describeDay(DateTime.makeUnsafe(startOfHour), now, weekdayHourFormat)}`;
  }

  const estimate = estimates.find(({ from }) => left >= from);

  if (estimate === undefined) {
    return "Runs out soon";
  }

  const { step, unit, format } = estimate;

  return `Runs out in about ${format.format((Math.floor(left / step) * step) / unit)}`;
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
    cap: limit === null ? null : money.format(limit),
    left: limit === null ? null : money.format(Math.max(0, limit - used)),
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

type ReadingCheck = LimitsCheck | "older";

export function describeCheck(check: ReadingCheck, agent: string) {
  switch (check) {
    case "ready":
      return null;
    case "older":
      return { short: "Older reading", full: `Showing an older reading for ${agent}.` };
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

const WindowIdentity = Schema.Struct({
  group: Schema.String,
  reset: Schema.NullOr(Schema.Finite),
  slot: Schema.Int,
});

function windowIdentities(
  windows: readonly LimitWindow[],
  previous: readonly (typeof WindowIdentity.Type)[],
) {
  const unmatched = new Set(previous);
  let next = previous.reduce((max, { slot }) => Math.max(max, slot + 1), 0);

  function take(group: string, reset?: number | null) {
    for (const held of unmatched) {
      if (held.group === group && (reset === undefined || held.reset === reset)) {
        unmatched.delete(held);

        return held.slot;
      }
    }

    return undefined;
  }

  const exact = windows.map(({ name, minutes, resetsAt }) => {
    const group = JSON.stringify([name, minutes]);
    const reset = resetsAt?.epochMilliseconds ?? null;

    return { group, reset, slot: take(group, reset) };
  });

  return exact.map(({ group, reset, slot }) => ({
    group,
    reset,
    slot: slot ?? take(group) ?? next++,
  }));
}

export const AccountState = Schema.Struct({
  windows: Schema.Array(WindowIdentity),
  key: Schema.String,
  readAt: Schema.DateTimeUtc,
  failed: Schema.Boolean,
  open: Schema.Boolean,
});

export type AccountState = typeof AccountState.Type;

const homeOrder = Order.Struct({ machine: Order.String, home: Order.String });

export function accountRows(limits: readonly AccountLimits[], previous: readonly AccountState[]) {
  const byKey = new Map(previous.map((state, index) => [state.key, { ...state, index }]));

  const rows = limits.map((account) => {
    const { check, key, readAt } = account;
    const earlier = byKey.get(key);
    const fellBack = earlier !== undefined && DateTime.isGreaterThan(earlier.readAt, readAt);

    const recovered = check === "ready" && !fellBack;
    const failed = check === "failed" || (!recovered && earlier?.failed === true);

    const state = {
      windows: windowIdentities(account.windows, earlier?.windows ?? []),
      key,
      readAt: fellBack ? earlier.readAt : readAt,
      failed,
      open: earlier?.open ?? false,
    };

    const outcome: ReadingCheck =
      failed && check === "reading"
        ? "failed"
        : fellBack && (check === "ready" || check === "reading")
          ? "older"
          : check;

    return {
      account: { ...account, homes: Array.sort(account.homes, homeOrder) },
      outcome,
      state,
      index: earlier?.index ?? previous.length,
    };
  });

  return rows.toSorted((a, b) => a.index - b.index);
}

export function readingStatus(
  account: AccountLimits,
  {
    now,
    hubUnavailable,
    outcome,
  }: {
    readonly now: number;
    readonly hubUnavailable: boolean;
    readonly outcome: ReadingCheck;
  },
) {
  if (hubUnavailable) {
    return { muted: true, failed: false, note: "Hub unavailable" };
  }

  const old = isOldReading(account, now);

  return {
    failed: outcome === "failed",
    muted: old || (outcome !== "ready" && outcome !== "reading"),
    note: describeCheck(outcome, agentNames[account.tool])?.short ?? (old ? "Old reading" : null),
  };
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

function accountPlace(
  account: AccountLimits,
  accounts: readonly AccountLimits[],
  machineName: (machine: MachineId) => string,
) {
  const rivals = accounts.filter((other) => other !== account && other.tool === account.tool);

  if (rivals.length === 0) {
    return null;
  }

  const [{ home, machine }] = account.homes;
  const others = rivals.flatMap((other) => other.homes);

  const shared = others.some((place) => place.home === home);

  const folder = distinctFolder(
    home,
    others.flatMap((place) => (!shared || place.machine === machine ? [place.home] : [])),
  );

  return shared ? `${machineName(machine)} · ${folder}` : folder;
}

export function tellApart(
  accounts: readonly AccountLimits[],
  machineName: (machine: MachineId) => string,
) {
  const labels = accounts.map((account) => ({
    tool: account.tool,
    place: accountPlace(account, accounts, machineName),
  }));

  return labels.map((label) => {
    const same = labels.filter(({ tool, place }) => tool === label.tool && place === label.place);

    return same.length > 1 ? `${label.place} · ${same.indexOf(label) + 1}` : label.place;
  });
}
