import { menuCheck, menuDivider, menuLegend, toggled } from "./overviewMenus.ts";

import type { Html } from "effect/ui/html";

export interface FacetOption<Value> {
  readonly value: Value;
  readonly label: string;
  readonly count: number | null;
}

const byLabel = <Value>(left: FacetOption<Value>, right: FacetOption<Value>) =>
  left.label.localeCompare(right.label, undefined, { numeric: true });

export function tally<Row, Key>(
  rows: ReadonlyArray<Row>,
  key: (row: Row) => Key,
  amount: (row: Row) => number,
) {
  const counts = new Map<Key, number>();

  for (const row of rows) {
    counts.set(key(row), (counts.get(key(row)) ?? 0) + amount(row));
  }

  return counts;
}

export function facetOptions<Value extends string | null>(
  counts: ReadonlyMap<string | null, number> | null,
  ids: Iterable<Value>,
  label: (id: Value) => string,
): ReadonlyArray<FacetOption<Value>> {
  return [...new Set(ids)]
    .map((value) => ({ value, label: label(value), count: counts && (counts.get(value) ?? 0) }))
    .toSorted(byLabel);
}

const searchableOptions = 8;

const facetClass = menuDivider + " first-of-type:mt-0 first-of-type:border-t-0 first-of-type:pt-0";

const field = "mt-1 min-h-9 w-full rounded-md border border-line bg-surface px-2 text-sm";
const fieldInput = field + " block";
const dateInput = field + " flex items-center text-ink";

export function listOrNothing<Item>(items: ReadonlyArray<Item>) {
  return items.length > 0 ? items : undefined;
}

interface Facet<M, Value> {
  readonly options: ReadonlyArray<FacetOption<Value>>;
  readonly active: ReadonlyArray<Value> | undefined;
  readonly onChange: (next: ReadonlyArray<Value> | undefined) => M;
}

function facetChecks<M, Value extends string | null>(
  h: Html.H<M>,
  { options, active, onChange }: Facet<M, Value>,
) {
  return options.map(({ value, label, count }) =>
    menuCheck(h, {
      id: value ?? "none",
      label,
      count,
      checked: active?.includes(value) ?? false,
      onChange: (checked) => onChange(listOrNothing(toggled(active ?? [], value, checked))),
    }),
  );
}

const plurals = { project: "projects", repository: "repositories" };

export function searchFacet<M, Value extends string | null>(
  h: Html.H<M>,
  facet: Facet<M, Value> & {
    readonly legend: string;
    readonly noun: keyof typeof plurals;
    readonly find: string;
    readonly onFind: (find: string) => M;
  },
) {
  const { legend, noun, options, find, onFind } = facet;
  const wanted = find.trim().toLowerCase();
  const shown = options.filter(({ label }) => label.toLowerCase().includes(wanted));

  return (
    options.length > 0 &&
    h.fieldset
      .key(legend)
      .class(facetClass)
      .children(
        h.legend.class("float-start w-full " + menuLegend).children(legend),
        options.length > searchableOptions &&
          h.div.class("w-full px-3 pb-1").children(
            h.input
              .attrs({
                type: "search",
                "aria-label": `Find a ${noun}`,
                placeholder: `Find a ${noun}`,
                autocomplete: "off",
              })
              .class(fieldInput)
              .value(find)
              .on("input", ({ value }) => onFind(value)),
          ),
        h.div
          .class("clear-both max-h-54 overflow-y-auto overscroll-contain")
          .children(
            facetChecks(h, { ...facet, options: shown }),
            shown.length === 0 &&
              h.p.class("px-3 py-2 text-sm text-ink-muted").children(`No ${plurals[noun]} match.`),
          ),
      )
  );
}

export function checkFacet<M, Value extends string | null>(
  h: Html.H<M>,
  facet: Facet<M, Value> & { readonly legend: string },
) {
  const { legend, options } = facet;

  return (
    options.length > 0 &&
    h.fieldset
      .key(legend)
      .class(facetClass)
      .children(
        h.legend.class("float-start w-full " + menuLegend).children(legend),
        facetChecks(h, facet),
      )
  );
}

export function dateField<M>(
  h: Html.H<M>,
  options: {
    readonly label: string;
    readonly value: string | undefined;
    readonly min?: string | undefined;
    readonly max?: string | undefined;
    readonly onChange: (day: string | undefined) => M | undefined;
  },
) {
  const { label, value = "", min, max = "9999-12-31", onChange } = options;

  return h.label
    .key(label)
    .class("min-w-0 text-xs text-ink-muted")
    .children(
      label,
      h.input
        .attrs({ type: "date", min, max })
        .class(dateInput)
        .value(value)
        .on("change", (event) => onChange(event.value || undefined)),
    );
}
