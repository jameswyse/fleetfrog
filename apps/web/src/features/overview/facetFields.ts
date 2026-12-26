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

export function listOrNothing<Item>(items: ReadonlyArray<Item>) {
  return items.length > 0 ? items : undefined;
}
