import { Schema } from "effect";
import {
  Bot,
  Box,
  CalendarDays,
  CircleDashed,
  FolderGit2,
  FolderKanban,
  GitBranch,
  Gauge,
  Layers,
  Monitor,
  type IconNode,
} from "lucide";

import { agentNames } from "#/ui/agentNames.ts";
import { AgentIcon, BrandIcon } from "#/ui/BrandIcon.ts";
import { modelBrand } from "#/ui/brands.ts";
import { Icon } from "#/ui/Icon.ts";
import { MachineArt } from "#/ui/machineIcons/MachineIcon.ts";
import { PickedIcon } from "#/ui/PickedIcon.ts";
import { plural } from "#/ui/plural.ts";
import { projectIcon } from "#/ui/ProjectLabel.ts";
import { BranchKey, branchOf } from "@fleetfrog/protocol/domain/branchKey";
import { Fleet } from "@fleetfrog/protocol/domain/fleet";
import { HistoryTool } from "@fleetfrog/protocol/domain/history";
import {
  usageColumns,
  type UsageColumn,
  type UsageMeasure,
} from "@fleetfrog/protocol/domain/preferences";

import { Snapshot } from "../projects/directoryModel.ts";
import { machineNameIn } from "../projects/machineNameIn.ts";
import { projectTitleById } from "../projects/projectLabels.ts";

import type { Html } from "effect/ui/html";

import type { SessionCost } from "@fleetfrog/protocol/domain/history";
import type { UsageGrouping } from "@fleetfrog/protocol/domain/usage";

import type { Amount, UsageDays } from "./usageView.ts";

export const groupingLabels = {
  project: { label: "Project", others: "Other projects", icon: FolderKanban },
  repository: { label: "Repository", others: "Other repositories", icon: FolderGit2 },
  branch: { label: "Branch", others: "Other branches", icon: GitBranch },
  machine: { label: "Machine", others: "Other machines", icon: Monitor },
  model: { label: "Model", others: "Other models", icon: Box },
  agent: { label: "Provider", others: "Other providers", icon: Bot },
  type: { label: "Type", others: "Other types", icon: Layers },
  speed: { label: "Speed", others: "Other speeds", icon: Gauge },
  day: { label: "Day", others: "Other days", icon: CalendarDays },
} satisfies Record<UsageGrouping, { label: string; others: string; icon: IconNode }>;

export const columnLabels = {
  input: "Input",
  cacheRead: "Cache read",
  cacheWrite: "Cache write",
  output: "Output",
  reasoning: "Reasoning",
  cacheHitRate: "Cache hit rate",
  cacheSaving: "Cache savings",
} satisfies Record<UsageColumn, string>;

export const extraColumns = usageColumns.map((column) => ({
  column,
  label: columnLabels[column],
}));

export const measureLabels = {
  cost: "Cost",
  tokens: "Tokens",
} satisfies Record<UsageMeasure, string>;

export const compactNumber = new Intl.NumberFormat(undefined, {
  notation: "compact",
  maximumSignificantDigits: 3,
});

export const wholeNumber = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });

const currency = {
  style: "currency",
  currency: "USD",
  currencyDisplay: "narrowSymbol",
} as const;

const roundedDown = { ...currency, roundingMode: "floor" } as const;

const dollars = new Intl.NumberFormat(undefined, currency);

const fullDollars = new Intl.NumberFormat(undefined, roundedDown);

const compactDollars = new Intl.NumberFormat(undefined, {
  ...currency,
  notation: "compact",
  minimumFractionDigits: 0,
  maximumSignificantDigits: 3,
});

const wholeDollars = new Intl.NumberFormat(undefined, { ...currency, maximumFractionDigits: 0 });

const fullWholeDollars = new Intl.NumberFormat(undefined, {
  ...roundedDown,
  maximumFractionDigits: 0,
});

const shortensFrom = 1000;

export function money(cost: number) {
  return cost > 0 && cost < 0.01 ? `<${dollars.format(0.01)}` : dollars.format(cost);
}

export function shortMoney(cost: number) {
  return Math.abs(cost) >= shortensFrom ? wholeDollars.format(cost) : money(cost);
}

export function leastMoney(cost: number) {
  return fullDollars.format(cost);
}

function shortLeastMoney(cost: number) {
  return cost >= shortensFrom ? fullWholeDollars.format(cost) : leastMoney(cost);
}

export function describeCost(
  { known, complete }: SessionCost,
  {
    withSubagents,
    withCopies = false,
  }: { readonly withSubagents: boolean; readonly withCopies?: boolean },
) {
  const cost = complete ? `About ${dollars.format(known)}` : `At least ${leastMoney(known)}`;

  if (withSubagents && withCopies) {
    return `${cost} with subagents and other copies`;
  }

  return withSubagents ? `${cost} with subagents` : withCopies ? `${cost} with other copies` : cost;
}

export function describeUnpriced(tokens: number) {
  return tokens === 1 ? "1 unpriced token." : `${compactNumber.format(tokens)} unpriced tokens.`;
}

export function countingText(sessions: number) {
  return `Still counting usage for ${plural(sessions, "session")}.`;
}

export const refreshFailureText =
  "Unable to load the latest usage. FleetFrog will try again within a minute.";

export function isMinimum({ value, unpriced }: Amount) {
  return value > 0 && unpriced > 0;
}

export function amountFigure(measure: UsageMeasure, amount: Amount, size: "compact" | "whole") {
  const { value, unpriced } = amount;

  if (measure === "tokens") {
    return (size === "compact" ? compactNumber : wholeNumber).format(value);
  }

  if (unpriced > 0 && value === 0) {
    return "Unpriced";
  }

  if (amount.rounded !== undefined) {
    return amount.rounded === 0 && unpriced === 0 ? money(value) : dollars.format(amount.rounded);
  }

  if (isMinimum(amount)) {
    return (size === "compact" ? shortLeastMoney : leastMoney)(value);
  }

  return (size === "compact" ? shortMoney : money)(value);
}

export function amountText(measure: UsageMeasure, amount: Amount) {
  const figure = amountFigure(measure, amount, "whole");

  return isMinimum(amount) ? `At least ${figure}` : figure;
}

export function axisText(measure: UsageMeasure, value: number) {
  return (measure === "cost" ? compactDollars : compactNumber).format(value);
}

export const percent = new Intl.NumberFormat(undefined, {
  style: "percent",
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

export function notReported<M>(h: Html.H<M>) {
  return [
    h.span.attr("aria-hidden", "true").children("–"),
    h.span.class("sr-only").children("Not reported"),
  ];
}

export function shareText({ value, unpriced }: Amount, all: number) {
  return value === 0 && unpriced > 0 ? "–" : percent.format(all === 0 ? 0 : value / all);
}

const dayFormat = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

const shortDayFormat = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

const hourFormat = new Intl.DateTimeFormat(undefined, { hour: "numeric", timeZone: "UTC" });

const monthFormat = new Intl.DateTimeFormat(undefined, {
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

const startDate = (start: string) => new Date(start.length > 10 ? start + "Z" : start);

function startFormat(start: string, day: Intl.DateTimeFormat) {
  switch (start.length) {
    case 7:
      return monthFormat;
    case 10:
      return day;
    default:
      return hourFormat;
  }
}

export function describeStart(start: string) {
  return startFormat(start, dayFormat).format(startDate(start));
}

export function shortStart(start: string) {
  return startFormat(start, shortDayFormat).format(startDate(start));
}

export function describeDays({ from, to }: UsageDays) {
  return from === to
    ? dayFormat.format(startDate(from))
    : shortDayFormat.formatRange(startDate(from), startDate(to));
}

const datedFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" });

export function describeDates({ from, to }: UsageDays) {
  return datedFormat.formatRange(startDate(from), startDate(to));
}

export const UsageNames = Schema.Struct({
  snapshot: Schema.NullOr(Snapshot),
  fleet: Schema.NullOr(Fleet),
});
export type UsageNames = typeof UsageNames.Type;

const isAgent = Schema.is(HistoryTool);

export function agentName(agent: string | null) {
  return isAgent(agent) ? agentNames[agent] : (agent ?? "Unknown provider");
}

export function UsageAgentIcon<M>(h: Html.H<M>, agent: string | null, size: string) {
  return isAgent(agent) ? AgentIcon(h, agent, size) : Icon(h, Bot, size);
}

const remotePrefix = "remote:";

function repositoryName(key: string | null, fleet: Fleet | null) {
  if (key === null) {
    return "No repository";
  }

  const known = [...(fleet?.repositories ?? []), ...(fleet?.archive ?? [])].find(
    (repository) => repository.key === key,
  );

  if (known) {
    return known.label;
  }

  return key.startsWith(remotePrefix)
    ? key.slice(remotePrefix.length)
    : `Local repository (${key.replace(/^root:/u, "").slice(0, 7)})`;
}

export function groupFilterPicture(
  by: UsageGrouping,
  id: string | null,
  { snapshot, fleet }: UsageNames,
) {
  if (by === "machine") {
    return fleet?.machines.find((machine) => machine.id === id);
  }

  return by === "project" && id !== null ? projectIcon(snapshot, id) : undefined;
}

export function groupName(by: UsageGrouping, id: string | null, { snapshot, fleet }: UsageNames) {
  switch (by) {
    case "project":
      return id === null ? "No project" : projectTitleById(snapshot, id);
    case "repository":
      return repositoryName(id, fleet);

    case "branch": {
      if (id === null) {
        return "Unknown branch";
      }

      const { repository, branch } = branchOf(BranchKey.make(id));

      return `${branch} · ${repositoryName(repository, fleet)}`;
    }

    case "machine":
      return machineNameIn({ snapshot, fleet }, id);
    case "model":
      return id ?? "Unknown model";
    case "agent":
      return agentName(id);

    case "type": {
      const column = usageColumns.find((value) => value === id);

      return column ? columnLabels[column] : "Other";
    }

    case "speed":
      return id === "fast" ? "Fast" : "Standard";
    case "day":
      return id === null ? "" : describeStart(id);

    default: {
      const _exhaustive: never = by;

      return _exhaustive;
    }
  }
}

export function GroupPicture<M>(
  h: Html.H<M>,
  { key, by, id, names }: { key: string; by: UsageGrouping; id: string | null; names: UsageNames },
) {
  switch (by) {
    case "project": {
      if (id === null) {
        return Icon(h, CircleDashed, "size-5");
      }

      const icon = projectIcon(names.snapshot, id);

      return PickedIcon(h, {
        key,
        icon,
        fallback: "project",
        className: "size-5",
      });
    }

    case "repository":
      return Icon(h, id === null ? CircleDashed : FolderGit2, "size-5");
    case "branch":
      return Icon(h, id === null ? CircleDashed : GitBranch, "size-5");

    case "machine": {
      const machine = names.fleet?.machines.find((other) => other.id === id);

      return machine
        ? MachineArt(h, { key, machine, className: "h-6" })
        : Icon(h, Monitor, "size-5");
    }

    case "model": {
      const brand = modelBrand(id);

      return brand === null ? Icon(h, Box, "size-5") : BrandIcon(h, brand, "size-5");
    }

    case "agent":
      return UsageAgentIcon(h, id, "size-5");
    case "type":
    case "speed":
      return null;
    case "day":
      return Icon(h, CalendarDays, "size-5");

    default: {
      const _exhaustive: never = by;

      return _exhaustive;
    }
  }
}
