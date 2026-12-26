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

const dateInput =
  "mt-1 min-h-9 w-full rounded-md border border-line bg-surface px-2 text-sm flex items-center text-ink";

export function listOrNothing<Item>(items: ReadonlyArray<Item>) {
  return items.length > 0 ? items : undefined;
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
