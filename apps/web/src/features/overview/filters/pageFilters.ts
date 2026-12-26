import { listOrNothing, type FacetOption } from "../facetFields.ts";
import { toggled } from "../overviewMenus.ts";
import { activeFilters } from "./filterFields.ts";

import type { FilePath } from "@fleetfrog/protocol/domain/history";

import type { OverviewChoice } from "../overviewSections.ts";
import type {
  FieldId,
  FilterChange,
  FilterDates,
  FilterField,
  FilterSymbol,
} from "./filterFields.ts";

export interface PageFilter<M> {
  readonly field: FilterField;
  readonly onChange: (change: FilterChange) => M | undefined;
}

export const isFiltered = (filters: ReadonlyArray<PageFilter<unknown> | false>) =>
  filters.some((filter) => filter !== false && activeFilters(filter.field).length > 0);

const keyOf = (value: string | null) => value ?? "";

export function choiceFilter<M, Value extends string | null>(options: {
  readonly id: FieldId;
  readonly options: ReadonlyArray<FacetOption<Value>>;
  readonly active: ReadonlyArray<Value> | undefined;
  readonly label: (value: Value) => string;
  readonly problem?: string | null;
  readonly onChange: (next: ReadonlyArray<Value> | undefined) => M;
}): PageFilter<M> {
  const { id, options: offered, active = [], label, problem = null, onChange } = options;

  return {
    field: {
      kind: "choices",
      id,
      options: offered.map((option) => ({
        key: keyOf(option.value),
        label: option.label,
        count: option.count,
      })),
      chosen: active.map((value) => ({ key: keyOf(value), label: label(value) })),
      problem,
      single: false,
      shortcuts: null,
    },
    onChange: (change) => {
      if (change.kind !== "chose") {
        return undefined;
      }

      const removed = active.find((value) => keyOf(value) === change.key);
      const added = offered.find(({ value }) => keyOf(value) === change.key);

      return removed !== undefined
        ? onChange(listOrNothing(toggled(active, removed, false)))
        : added && onChange(toggled(active, added.value, true));
    },
  };
}

export function singleFilter<M, Value extends string>(options: {
  readonly id: FieldId;
  readonly options: ReadonlyArray<FacetOption<Value> & { readonly symbol?: FilterSymbol }>;
  readonly active: Value | undefined;
  readonly label: (value: Value) => string;
  readonly shortcuts?: { readonly allCount: number | null };
  readonly onChange: (next: Value | undefined) => M;
}): PageFilter<M> {
  const { id, options: offered, active, label, shortcuts = null, onChange } = options;

  return {
    field: {
      kind: "choices",
      id,
      options: offered.map((option) => ({
        key: option.value,
        label: option.label,
        count: option.count,
        ...(option.symbol && { symbol: option.symbol }),
      })),
      chosen: active === undefined ? [] : [{ key: active, label: label(active) }],
      problem: null,
      single: true,
      shortcuts,
    },
    onChange: (change) =>
      change.kind === "chose"
        ? onChange(
            change.key === active
              ? undefined
              : offered.find(({ value }) => value === change.key)?.value,
          )
        : undefined,
  };
}

export function dateFilter<M>(options: {
  readonly id: FieldId;
  readonly dates: FilterDates;
  readonly onChange: (dates: {
    readonly period: FilterDates["period"];
    readonly from: FilterDates["from"];
    readonly to: FilterDates["to"];
  }) => M;
}): PageFilter<M> {
  const { id, dates, onChange } = options;
  const { period, from, to } = dates;

  return {
    field: { kind: "dates", id, dates: period === undefined ? { from, to } : { period } },
    onChange: (change) =>
      change.kind === "dated"
        ? onChange({ period: change.dates.period, from: change.dates.from, to: change.dates.to })
        : undefined,
  };
}

export function fileFilter<M>(options: {
  readonly id: FieldId;
  readonly path: typeof FilePath.Type | undefined;
  readonly onChange: (path: typeof FilePath.Type | undefined) => M;
}): PageFilter<M> {
  const { id, path = null, onChange } = options;

  return {
    field: { kind: "file", id, path },
    onChange: (change) =>
      change.kind === "filed" ? onChange(change.path ?? undefined) : undefined,
  };
}

export function switchFilter<M>(options: {
  readonly id: FieldId;
  readonly on: boolean;
  readonly count: number | null;
  readonly onChange: (on: boolean) => M;
}): PageFilter<M> {
  const { id, on, count, onChange } = options;

  return {
    field: { kind: "switch", id, on, count },
    onChange: (change) => (change.kind === "switched" ? onChange(change.on) : undefined),
  };
}

export function linkedFilter<M>(options: {
  readonly id: FieldId;
  readonly path: string;
  readonly onRemove: M;
}): PageFilter<M> {
  const { id, path, onRemove } = options;

  return {
    field: { kind: "linked", id, path },
    onChange: (change) => (change.kind === "switched" ? onRemove : undefined),
  };
}

export function groupFilter<M, Selection extends string>(options: {
  readonly choices: ReadonlyArray<OverviewChoice<Selection>>;
  readonly selection: Selection | null;
  readonly onChange: (next: Selection | undefined) => M;
}): PageFilter<M> {
  const { choices, selection, onChange } = options;

  const offered = choices.flatMap(({ selection: value, label, count }) =>
    value === null ? [] : [{ value, label, count }],
  );

  return singleFilter({
    id: "group",
    options: offered,
    active: selection ?? undefined,
    label: (chosen) => offered.find(({ value }) => value === chosen)?.label ?? chosen,
    shortcuts: { allCount: choices.find((choice) => choice.selection === null)?.count ?? null },
    onChange,
  });
}
