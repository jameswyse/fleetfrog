import { assert, test } from "ubqtest";

import { readTable, sortRows } from "./readTable.ts";

const csv = { separator: ",", cut: false };

test("commas, quotes and line breaks inside quotes stay in their cell", () => {
  const table = readTable(
    'Bed,Notes,Litres\r\n"North, by the gate","Said ""too dry""\nWater twice",12\r\nInlet,,4.5\r\n',
    csv,
  );

  assert.deepEqual(table.headings, ["Bed", "Notes", "Litres"]);
  assert.deepEqual(table.rows, [
    ["North, by the gate", 'Said "too dry"\nWater twice', "12"],
    ["Inlet", "", "4.5"],
  ]);
  assert.deepEqual(table.numeric, [false, false, true]);
});

test("a tab-separated file keeps its commas, and a quote inside a word is only a quote", () => {
  const table = readTable('Bed\tNotes\nInlet\t6" pipe, new\n', { separator: "\t", cut: false });

  assert.deepEqual(table.rows, [["Inlet", '6" pipe, new']]);
});

test("rows of different lengths make a table as wide as the longest, and blank lines are left out", () => {
  const table = readTable("Bed\nInlet,4,reeds\n\nMoss wall\n", csv);

  assert.deepEqual(table.headings, ["Bed", "", ""]);
  assert.deepEqual(table.rows, [["Inlet", "4", "reeds"], ["Moss wall"]]);
});

test("a row the preview cut short is left out, whether it ends in a cell or in quotes", () => {
  assert.deepEqual(readTable("Bed,Litres\nInlet,4\nMoss wa", { ...csv, cut: true }).rows, [
    ["Inlet", "4"],
  ]);
  assert.deepEqual(readTable('Bed,Litres\nInlet,4\n"Moss\nwa', csv).rows, [["Inlet", "4"]]);
});

test("a column of numbers sorts by value and other columns as words, with empty cells last", () => {
  const table = readTable("Bed,Litres\nreeds 10,9\nReeds 2,\nmoss,10\nInlet,-1.5\n", csv);

  const sorted = (column: number, ascending: boolean) =>
    sortRows(table, { column, ascending }).map((row) => row[column]);

  assert.deepEqual(sorted(1, true), ["-1.5", "9", "10", ""]);
  assert.deepEqual(sorted(1, false), ["10", "9", "-1.5", ""]);
  assert.deepEqual(sorted(0, true), ["Inlet", "moss", "Reeds 2", "reeds 10"]);
  assert.equal(sortRows(table, null), table.rows);
});
