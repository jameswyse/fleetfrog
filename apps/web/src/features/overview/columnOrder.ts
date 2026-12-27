import { Equal } from "effect";

interface Named<Column extends string> {
  readonly column: Column;
}

export function inColumnOrder<Column extends string, Item extends Named<Column>>(
  columns: ReadonlyArray<Item>,
  order: ReadonlyArray<Column>,
): ReadonlyArray<Item> {
  const placed = [...new Set(order)].flatMap((name) =>
    columns.filter(({ column }) => column === name),
  );

  for (const [index, item] of columns.entries()) {
    const previous = columns[index - 1];

    if (!placed.includes(item)) {
      placed.splice(previous === undefined ? 0 : placed.indexOf(previous) + 1, 0, item);
    }
  }

  return placed;
}

export function shownColumns<Column extends string, Item extends Named<Column>>(
  columns: ReadonlyArray<Item>,
  view: {
    readonly columnOrder: ReadonlyArray<Column>;
    readonly hiddenColumns: ReadonlyArray<Column>;
  },
) {
  return inColumnOrder(columns, view.columnOrder).filter(
    ({ column }) => !view.hiddenColumns.includes(column),
  );
}

export function rearrangedColumns<Column extends string>(
  columns: ReadonlyArray<Named<Column>>,
  order: ReadonlyArray<Column>,
  arranged: ReadonlyArray<Column>,
): ReadonlyArray<Column> {
  const following = arranged[Symbol.iterator]();

  const next = inColumnOrder(columns, order).map(({ column }) =>
    arranged.includes(column) ? (following.next().value ?? column) : column,
  );

  return Equal.equals(
    next,
    columns.map(({ column }) => column),
  )
    ? []
    : next;
}
