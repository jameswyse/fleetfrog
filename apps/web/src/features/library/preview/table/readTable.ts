import { Schema } from "effect";

import { mostColumns } from "./mostColumns.ts";

export const SavedTable = Schema.Struct({
  headings: Schema.Array(Schema.String),
  rows: Schema.Array(Schema.Array(Schema.String)),
  numeric: Schema.Array(Schema.Boolean),
  columns: Schema.Int,
});
export type SavedTable = typeof SavedTable.Type;

export const TableSort = Schema.Struct({ column: Schema.Int, ascending: Schema.Boolean });
export type TableSort = typeof TableSort.Type;

function recordsIn(text: string, separator: string) {
  const records: Array<Array<string>> = [];
  let row: Array<string> = [];
  let cell = "";
  let quoted = false;
  let hasQuotes = false;
  let from = 0;

  const endCell = (to: number) => {
    row.push(cell + text.slice(from, to));
    cell = "";
  };

  const takeRecord = () => {
    const record = row;
    const isBlankLine = !hasQuotes && record.length === 1 && record[0] === "";

    row = [];
    hasQuotes = false;

    return isBlankLine ? null : record;
  };

  for (let index = 0; index < text.length; index++) {
    const character = text[index];

    if (quoted) {
      if (character === '"') {
        cell += text.slice(from, index);
        from = index + 1;

        if (text[from] === '"') {
          index = from;
        } else {
          quoted = false;
        }
      }
    } else if (character === '"' && cell === "" && from === index) {
      quoted = true;
      hasQuotes = true;
      from = index + 1;
    } else if (character === separator) {
      endCell(index);
      from = index + 1;
    } else if (character === "\n" || character === "\r") {
      endCell(index);

      const record = takeRecord();

      if (record !== null) {
        records.push(record);
      }

      index += character === "\r" && text[index + 1] === "\n" ? 1 : 0;
      from = index + 1;
    }
  }

  endCell(text.length);

  return { records, unfinished: takeRecord() };
}

const isFilled = (cell: string) => cell.trim() !== "";
const errors = new Set(["#N/A", "#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#NULL!"]);
const isCounted = (cell: string) => isFilled(cell) && !errors.has(cell.trim());

const writtenNumber = /^([-+]?)[$€£¥]?(\d{1,3}(?:,\d{3})+|\d*)(\.\d+)?%?$/u;

function numberIn(cell: string) {
  const [, sign = "", whole = "", fraction = ""] = writtenNumber.exec(cell.trim()) ?? [];

  return whole + fraction === "" ? Number.NaN : Number(sign + whole.replaceAll(",", "") + fraction);
}

export function tableOf(
  records: ReadonlyArray<ReadonlyArray<string>>,
  {
    firstRowIsData,
    columns: known = 0,
  }: { readonly firstRowIsData: boolean; readonly columns?: number },
): SavedTable {
  const [first = [], ...rest] = records;
  const titles = firstRowIsData ? [] : first;
  const rows = firstRowIsData ? records : rest;

  const columns = rows.reduce(
    (widest, row) => Math.max(widest, row.length),
    Math.max(known, titles.length),
  );

  const width = Math.min(columns, mostColumns);
  const filled = Array.from({ length: width }, () => 0);
  const numbers = Array.from({ length: width }, () => 0);

  for (const row of rows) {
    for (const [column, cell] of row.slice(0, width).entries()) {
      if (isCounted(cell)) {
        filled[column] = (filled[column] ?? 0) + 1;
        numbers[column] = (numbers[column] ?? 0) + (Number.isNaN(numberIn(cell)) ? 0 : 1);
      }
    }
  }

  return {
    headings: filled.map((_, column) => titles[column] ?? ""),
    rows,
    numeric: filled.map((count, column) => count > 0 && count === numbers[column]),
    columns,
  };
}

export function readTable(
  text: string,
  {
    separator,
    cut,
    firstRowIsData = false,
  }: {
    readonly separator: string;
    readonly cut: boolean;
    readonly firstRowIsData?: boolean;
  },
) {
  const { records, unfinished } = recordsIn(text, separator);
  const isCutShort = cut && records.length > 0;

  return tableOf(unfinished === null || isCutShort ? records : [...records, unfinished], {
    firstRowIsData,
  });
}

const byText = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export function sortRows({ rows, numeric }: SavedTable, sort: TableSort | null) {
  if (sort === null) {
    return rows;
  }

  const { column, ascending } = sort;
  const isNumeric = numeric[column] === true;

  const keyed = rows.map((row) => {
    const cell = row[column] ?? "";
    const value = isNumeric ? numberIn(cell) : 0;

    return { row, cell, isEmpty: !isFilled(cell) || Number.isNaN(value), value };
  });

  const byValue = (left: (typeof keyed)[number], right: (typeof keyed)[number]) => {
    if (left.value !== right.value || Number.isSafeInteger(left.value)) {
      return left.value - right.value;
    }

    return left.value < 0
      ? byText.compare(right.cell, left.cell)
      : byText.compare(left.cell, right.cell);
  };

  const compare = isNumeric
    ? byValue
    : (left: (typeof keyed)[number], right: (typeof keyed)[number]) =>
        byText.compare(left.cell, right.cell);

  return keyed
    .toSorted((left, right) => {
      if (left.isEmpty || right.isEmpty) {
        return Number(left.isEmpty) - Number(right.isEmpty);
      }

      return ascending ? compare(left, right) : compare(right, left);
    })
    .map(({ row }) => row);
}
