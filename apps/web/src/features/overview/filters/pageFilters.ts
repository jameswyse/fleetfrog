import { listOrNothing, type FacetOption } from "../facetFields.ts";
import { toggled } from "../overviewMenus.ts";
import { activeFilters, fieldNames } from "./filterFields.ts";

import type { FilePath } from "@fleetfrog/protocol/domain/history";

import type { OverviewChoice } from "../overviewSections.ts";
import type {
  DatesField,
  FieldId,
  FilterChange,
  FilterDates,
  FilterField,
  FilterPeriod,
  FilterPicture,
  FilterSymbol,
} from "./filterFields.ts";

export interface PageFilter<M, Field extends FilterField = FilterField> {
  readonly field: Field;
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
  readonly picture?: (value: Value) => FilterPicture | undefined;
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
        picture: options.picture?.(option.value),
        count: option.count,
      })),
      chosen: active.map((value) => ({
        key: keyOf(value),
        label: label(value),
        picture: options.picture?.(value),
      })),
      finder: false,
      loading: false,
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

export function singleFilter<M, Value extends string | null>(options: {
  readonly id: FieldId;
  readonly options: ReadonlyArray<
    FacetOption<Value> & { readonly symbol?: FilterSymbol; readonly isDefault?: boolean }
  >;
  readonly active: Value | undefined;
  readonly label: (value: Value) => string;
  readonly picture?: (value: Value) => FilterPicture | undefined;
  readonly shortcuts?: { readonly allCount: number | null };
  readonly fetched?: { readonly loading: boolean; readonly problem: string | null };
  readonly onChange: (next: Value | undefined) => M;
}): PageFilter<M> {
  const { id, options: offered, active, label, shortcuts = null, fetched, onChange } = options;

  return {
    field: {
      kind: "choices",
      id,
      options: offered.map((option) => ({
        key: keyOf(option.value),
        label: option.label,
        picture: options.picture?.(option.value),
        count: option.count,
        ...(option.symbol && { symbol: option.symbol }),
        ...(option.isDefault && { isDefault: true }),
      })),
      chosen:
        active === undefined
          ? []
          : [{ key: keyOf(active), label: label(active), picture: options.picture?.(active) }],
      finder: fetched !== undefined,
      loading: fetched?.loading ?? false,
      problem: fetched?.problem ?? null,
      single: true,
      shortcuts,
    },
    onChange: (change) =>
      change.kind === "chose"
        ? onChange(
            active !== undefined && change.key === keyOf(active)
              ? undefined
              : offered.find(({ value }) => keyOf(value) === change.key)?.value,
          )
        : undefined,
  };
}

type Days = Pick<FilterDates, "from" | "to">;

export function dateFilter<M, Period extends FilterPeriod>(options: {
  readonly id: FieldId;
  readonly periods: ReadonlyArray<Period>;
  readonly dates: Days & { readonly period?: Period | undefined };
  readonly required?: {
    readonly daysShown: Days;
    readonly bounds: NonNullable<DatesField["bounds"]>;
  };
  readonly onChange: (dates: {
    readonly period: Period | undefined;
    readonly from: Days["from"];
    readonly to: Days["to"];
  }) => M | undefined;
}): PageFilter<M, DatesField> {
  const { id, periods, dates, required, onChange } = options;
  const { period, from, to } = dates;
  const days = period === undefined ? { from, to } : {};

  return {
    field: {
      kind: "dates",
      id,
      periods,
      dates: period === undefined ? days : { period },
      daysShown: required?.daysShown ?? days,
      bounds: required?.bounds ?? null,
    },
    onChange: (change) =>
      change.kind === "dated"
        ? onChange({
            period: periods.find((name) => name === change.dates.period),
            from: change.dates.from,
            to: change.dates.to,
          })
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
  readonly label: string;
  readonly name: string;
  readonly onRemove: M;
}): PageFilter<M> {
  const { id, label, name, onRemove } = options;

  return {
    field: { kind: "linked", id, chosen: [{ key: id, label, name }] },
    onChange: (change) => (change.kind === "chose" ? onRemove : undefined),
  };
}

export function linkedChoices<M, Value extends string | null>(options: {
  readonly id: FieldId;
  readonly active: ReadonlyArray<Value> | undefined;
  readonly label: (value: Value) => string;
  readonly onChange: (next: ReadonlyArray<Value> | undefined) => M;
}): PageFilter<M> | false {
  const { id, active, label, onChange } = options;

  if (!active?.length) {
    return false;
  }

  const chosen = [...new Set(active)].map((value) => {
    const text = label(value);

    return {
      key: keyOf(value),
      label: text,
      name: `${text}, ${fieldNames[id].label.toLowerCase()}`,
    };
  });

  return {
    field: { kind: "linked", id, chosen },
    onChange: (change) =>
      change.kind === "chose"
        ? onChange(listOrNothing(active.filter((value) => keyOf(value) !== change.key)))
        : undefined,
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
