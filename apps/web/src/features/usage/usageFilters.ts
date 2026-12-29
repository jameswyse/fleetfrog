import { AsyncResult } from "effect/reactivity";

import { loadedValue } from "#/rpc/keepLoaded.ts";
import { HistoryTool } from "@fleetfrog/protocol/domain/history";
import { machinesWith } from "@fleetfrog/protocol/domain/machineFeature";
import { UsageRange } from "@fleetfrog/protocol/domain/preferences";

import { facetOptions } from "../overview/facetFields.ts";
import { dateFilter, linkedFilter, singleFilter } from "../overview/filters/pageFilters.ts";
import { groupFilterPicture, groupName } from "./usageLabels.ts";
import { daysIn, isUsageDay } from "./usageView.ts";

import type { ClientError } from "#/rpc/OwnerClient.ts";
import type { UsageFilters } from "@fleetfrog/protocol/domain/usage";

import type { UsageNames } from "./usageLabels.ts";
import type { FilterName, UsageDays, UsagePeriod } from "./usageView.ts";

type Read = AsyncResult.AsyncResult<UsagePeriod, ClientError>;

export function usagePeriodFilter<M>(options: {
  readonly range: UsageRange;
  readonly days: UsageDays | null;
  readonly today: string | null;
  readonly onRange: (range: UsageRange) => M;
  readonly onDays: (days: UsageDays) => M;
}) {
  const { range, days, today, onRange, onDays } = options;

  return dateFilter({
    id: "period",
    periods: UsageRange.literals,
    dates: days ?? { period: range },
    required: {
      daysShown: days ?? (today === null ? {} : daysIn(range, today)),
      bounds: { first: "2000-01-01", last: "2999-12-31" },
    },
    onChange: ({ period, from, to }) =>
      period !== undefined
        ? onRange(period)
        : isUsageDay(from) && isUsageDay(to)
          ? onDays({ from, to })
          : undefined,
  });
}

export function usageFilters<M>(options: {
  readonly withinProject: boolean;
  readonly filters: UsageFilters;
  readonly names: UsageNames;
  readonly projectsLoading: boolean;
  readonly reads: { readonly model: Read; readonly repository: Read; readonly machine: Read };
  readonly onFilter: (name: FilterName, id: string | null | undefined) => M;
}) {
  const { filters, names, projectsLoading, reads, onFilter } = options;
  const { snapshot } = names;
  const { branch } = filters;

  const filter = (
    name: Exclude<FilterName, "branch">,
    ids: ReadonlyArray<string | null>,
    fetched?: { readonly loading: boolean; readonly problem: string | null },
  ) => {
    const active = filters[name];
    const label = (id: string | null) => groupName(name, id, names);

    return singleFilter({
      id: name === "agent" ? "provider" : name,
      picture: (id) => groupFilterPicture(name, id, names),
      options: facetOptions(null, active === undefined ? ids : [...ids, active], label),
      active,
      label,
      ...(fetched && { fetched }),
      onChange: (id) => onFilter(name, id),
    });
  };

  const used = (name: keyof typeof reads, problem: string, known: ReadonlyArray<string> = []) => {
    const read = reads[name];
    const period = loadedValue(read);
    const failed = period === null && AsyncResult.isFailure(read);

    return filter(name, [...known, ...(period?.groups.map(({ id }) => id) ?? [])], {
      loading: period === null && !failed,
      problem: failed ? problem : null,
    });
  };

  return [
    filter("agent", HistoryTool.literals),
    used("model", "Unable to load models."),
    !options.withinProject &&
      filter("project", [...(snapshot?.projects.map(({ projectId }) => projectId) ?? []), null], {
        loading: projectsLoading,
        problem: snapshot === null && !projectsLoading ? "Unable to load projects." : null,
      }),
    used("repository", "Unable to load repositories."),
    branch !== undefined &&
      linkedFilter({
        id: "branch",
        label: groupName("branch", branch, names),
        name: `Branch ${groupName("branch", branch, names)}`,
        onRemove: onFilter("branch", undefined),
      }),
    used(
      "machine",
      "Unable to load machines.",
      options.withinProject
        ? []
        : machinesWith(snapshot?.machines ?? [], "sessions").map(({ machineId }) => machineId),
    ),
  ];
}
