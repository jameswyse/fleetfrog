import { Schema } from "effect";

export const SavedTable = Schema.Struct({
  headings: Schema.Array(Schema.String),
  rows: Schema.Array(Schema.Array(Schema.String)),
  numeric: Schema.Array(Schema.Boolean),
});
export type SavedTable = typeof SavedTable.Type;

export const TableSort = Schema.Struct({ column: Schema.Int, ascending: Schema.Boolean });
export type TableSort = typeof TableSort.Type;

const isBlank = (row: ReadonlyArray<string>) => row.length === 1 && row[0] === "";

function rowsIn(text: string, separator: string) {
  const rows: Array<Array<string>> = [];
  let row: Array<string> = [];
  let cell = "";
  let quoted = false;
  let from = 0;

  const endCell = (to: number) => {
    row.push(cell + text.slice(from, to));
    cell = "";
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
      from = index + 1;
    } else if (character === separator) {
      endCell(index);
      from = index + 1;
    } else if (character === "\n" || character === "\r") {
      endCell(index);
      rows.push(row);
      row = [];
      index += character === "\r" && text[index + 1] === "\n" ? 1 : 0;
      from = index + 1;
    }
  }

  endCell(text.length);
  rows.push(row);

  return { rows: rows.filter((cells) => !isBlank(cells)), endsInQuotes: quoted };
}

const numberIn = (cell: string) => (cell.trim() === "" ? Number.NaN : Number(cell));

export function readTable(
  text: string,
  { separator, cut }: { readonly separator: string; readonly cut: boolean },
): SavedTable {
  const read = rowsIn(text, separator);
  const whole = cut || read.endsInQuotes ? read.rows.slice(0, -1) : read.rows;
  const [headings = [], ...rows] = whole;
  const width = rows.reduce((widest, row) => Math.max(widest, row.length), headings.length);
  const columns = Array.from({ length: width }, (_, column) => column);

  return {
    headings: columns.map((column) => headings[column] ?? ""),
    rows,
    numeric: columns.map((column) => {
      const filled = rows.filter((row) => (row[column] ?? "").trim() !== "");

      return filled.length > 0 && filled.every((row) => !Number.isNaN(numberIn(row[column] ?? "")));
    }),
  };
}

const byText = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export function sortRows({ rows, numeric }: SavedTable, sort: TableSort | null) {
  if (sort === null) {
    return rows;
  }

  const { column, ascending } = sort;
  const cellOf = (row: ReadonlyArray<string>) => row[column] ?? "";

  const compare = numeric[column]
    ? (left: string, right: string) => numberIn(left) - numberIn(right)
    : byText.compare;

  return rows.toSorted((left, right) => {
    const [first, second] = [cellOf(left), cellOf(right)];
    const [firstEmpty, secondEmpty] = [first.trim() === "", second.trim() === ""];

    if (firstEmpty || secondEmpty) {
      return Number(firstEmpty) - Number(secondEmpty);
    }

    return ascending ? compare(first, second) : compare(second, first);
  });
}
