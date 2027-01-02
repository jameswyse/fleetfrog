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

test("only the row the preview cut short is left out, and a first row too long to finish still shows", () => {
  const cut = { ...csv, cut: true };

  assert.deepEqual(readTable("Bed,Litres\nInlet,4\nMoss wa", cut).rows, [["Inlet", "4"]]);
  assert.deepEqual(readTable('Bed,Litres\nInlet,4\n"Moss\nwa', cut).rows, [["Inlet", "4"]]);
  assert.deepEqual(readTable("Bed,Litres\nInlet,4\n", cut).rows, [["Inlet", "4"]]);
  assert.deepEqual(readTable("Bed,Litres,Spo", cut).headings, ["Bed", "Litres", "Spo"]);
  assert.deepEqual(readTable('Bed,Litres\n"Moss\nwall', csv).rows, [["Moss\nwall"]]);
});

test("an empty value in quotes is a row, and a table wider than the limit keeps its first columns", () => {
  assert.deepEqual(readTable('Label\n""\n\nend\n', csv).rows, [[""], ["end"]]);

  const wide = readTable(`Bed\n${"7,".repeat(4000)}\n${"Inlet\n".repeat(40_000)}`, csv);

  assert.equal(wide.columns, 4001);
  assert.equal(wide.headings.length, 200);
  assert.equal(wide.rows.length, 40_001);
  assert.deepEqual(wide.numeric.slice(0, 2), [false, true]);
});

test("a column of numbers sorts by value and other columns as words, with empty cells last", () => {
  const table = readTable("Bed,Litres\nreeds 10,9\nReeds 2,\nmoss,10\nInlet,-1.5\n", csv);

  const sorted = (column: number, ascending: boolean) =>
    sortRows(table, { column, ascending }).map((row) => row[column]);

  assert.deepEqual(sorted(1, true), ["-1.5", "9", "10", ""]);
  assert.deepEqual(sorted(1, false), ["10", "9", "-1.5", ""]);
  assert.deepEqual(sorted(0, true), ["Inlet", "moss", "Reeds 2", "reeds 10"]);
  assert.equal(sortRows(table, null), table.rows);

  const amounts = readTable('Amount\n"$2,000.00"\n$50.00\n-7\n12%\n', csv);

  assert.deepEqual(amounts.numeric, [true]);
  assert.deepEqual(sortRows(amounts, { column: 0, ascending: true }), [
    ["-7"],
    ["12%"],
    ["$50.00"],
    ["$2,000.00"],
  ]);

  const ids = readTable(
    "Id\n9007199254740993\n-9007199254740992\n9007199254740992\n-9007199254740993\n",
    csv,
  );

  assert.deepEqual(sortRows(ids, { column: 0, ascending: true }), [
    ["-9007199254740993"],
    ["-9007199254740992"],
    ["9007199254740992"],
    ["9007199254740993"],
  ]);

  assert.deepEqual(readTable("Part\n1E9\n2E3\n0x1F\n", csv).numeric, [false]);

  const owed = readTable("Owed\n-2\n#N/A\n-10\n12.5\n#DIV/0!\n12.25\n", csv);

  assert.deepEqual(sortRows(owed, { column: 0, ascending: true }).flat(), [
    "-10",
    "-2",
    "12.25",
    "12.5",
    "#N/A",
    "#DIV/0!",
  ]);
});

test("a file without headings keeps its first row as data, which then sorts with the rest", () => {
  const people = readTable("alice,30\nbob,20\n", { ...csv, firstRowIsData: true });

  assert.deepEqual(people.headings, ["", ""]);
  assert.deepEqual(people.numeric, [false, true]);
  assert.deepEqual(sortRows(people, { column: 1, ascending: true }), [
    ["bob", "20"],
    ["alice", "30"],
  ]);
  assert.deepEqual(readTable("alice,30\nbob,20\n", csv).rows, [["bob", "20"]]);
  assert.deepEqual(readTable("", { ...csv, firstRowIsData: true }).headings, []);
});

test("a decimal written without its leading zero sorts as a number", () => {
  const shares = readTable("Share\n.5\n.12\n0.25\n-.75\n", csv);

  assert.deepEqual(shares.numeric, [true]);
  assert.deepEqual(sortRows(shares, { column: 0, ascending: true }), [
    ["-.75"],
    [".12"],
    ["0.25"],
    [".5"],
  ]);
  assert.deepEqual(readTable("Mark\n.\n-\n$\n", csv).numeric, [false]);
});
