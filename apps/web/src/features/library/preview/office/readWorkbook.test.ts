import { strToU8, zipSync } from "fflate";
import { assert, test } from "ubqtest";

import { readWorkbook } from "./readWorkbook.ts";
import { packageOf, sheetOf, workbookOf, workbookParts } from "./workbookSamples.ts";

function packageFiles(parts: Readonly<Record<string, string>>) {
  return Object.fromEntries(Object.entries(parts).map(([name, xml]) => [name, strToU8(xml)]));
}

test("each visible sheet shows the values its cells store, and formulas show their last result", () => {
  const { sheets, unlisted } = readWorkbook(
    workbookOf({
      strings: ["Bed", "Litres", "Inlet &amp; reeds"],
      sheets: [
        {
          name: "Watering",
          rows: `<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="inlineStr"><is><r><t>Dry</t></r><r><t> bed</t></r><rPh><t>no</t></rPh></is></c></row>
            <row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>12.5</v></c><c r="C2" t="b"><v>1</v></c></row>
            <row r="3"><c r="A3" t="str"><f>A2&amp;"!"</f><v>Inlet!</v></c><c r="B3"><f>B2*2</f><v>25</v></c><c r="C3" t="e"><v>#DIV/0!</v></c></row>
            <row r="4"><c r="A4"><f>NOW()</f></c><c r="B4"><v>0.30000000000000004</v></c><c r="C4" t="b"><v>0</v></c></row>`,
        },
        { name: "Costs", rows: "", state: "hidden" },
        { name: "Notes", rows: `<row><c t="inlineStr"><is><t>Check the pump</t></is></c></row>` },
      ],
    }),
  );

  assert.equal(unlisted, 0);
  assert.deepEqual(
    sheets.map(({ name }) => name),
    ["Watering", "Notes"],
  );
  assert.deepEqual(sheets[0]?.rows, [
    ["Bed", "Litres", "Dry bed"],
    ["Inlet & reeds", "12.5", "TRUE"],
    ["Inlet!", "25", "#DIV/0!"],
    ["=NOW()", "0.3", "FALSE"],
  ]);
  assert.deepEqual(sheets[1]?.rows, [["Check the pump"]]);
});

test("a table that starts away from the corner loses its empty rows and leading columns", () => {
  const [sheet] = readWorkbook(
    workbookOf({
      sheets: [
        {
          name: "Beds",
          rows: `<row r="2"/><row r="3"><c r="C3" s="1"/></row>
            <row r="4"><c r="C4" t="inlineStr"><is><t>Bed</t></is></c><c r="E4" t="inlineStr"><is><t>Spot</t></is></c></row>
            <row r="9"><c r="D9"><v>4</v></c></row>`,
        },
      ],
    }),
  ).sheets;

  assert.deepEqual(sheet?.rows, [
    ["Bed", "", "Spot"],
    ["", "4"],
  ]);
  assert.equal(sheet?.columns, 3);
  assert.equal(sheet?.cut, false);
});

test("dates, times and percentages show as written values, in either date system", () => {
  const styles = `<numFmts count="3">
      <numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd\\ hh:mm:ss"/>
      <numFmt numFmtId="165" formatCode="[h]:mm"/>
      <numFmt numFmtId="166" formatCode="#,##0.00 &quot;days&quot;"/>
      <numFmt numFmtId="167" formatCode="0.0%"/>
    </numFmts>
    <cellXfs count="8">
      <xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="20"/><xf numFmtId="164"/>
      <xf numFmtId="165"/><xf numFmtId="166"/><xf numFmtId="167"/><xf numFmtId="9"/>
    </cellXfs>`;

  const rows = `<row r="1"><c r="A1" s="1"><v>46389</v></c><c r="B1" s="2"><v>0.5625</v></c><c r="C1" s="3"><v>46389.75</v></c><c r="D1" s="4"><v>1.5</v></c>
    <c r="E1" s="5"><v>1234.5</v></c><c r="F1" s="6"><v>0.125</v></c><c r="G1" s="7"><v>0.5</v></c><c r="H1" s="1"><v>1</v></c><c r="I1" s="1"><v>-3</v></c><c r="J1" s="99"><v>7</v></c></row>`;

  const shown = (settings: string) =>
    readWorkbook(workbookOf({ styles, settings, sheets: [{ name: "Log", rows }] })).sheets[0]
      ?.rows[0];

  assert.deepEqual(shown(""), [
    "2027-01-02",
    "13:30",
    "2027-01-02 18:00:00",
    "36:00",
    "1234.50",
    "12.5%",
    "50%",
    "1900-01-01",
    "-3",
    "7",
  ]);
  assert.deepEqual(shown(`<workbookPr date1904="1"/>`)?.slice(0, 3), [
    "2031-01-03",
    "13:30",
    "2031-01-03 18:00:00",
  ]);
});

test("a number rounds to the decimal places its format asks for, however many those are", () => {
  const styles = `<numFmts count="2">
      <numFmt numFmtId="164" formatCode="0.${"0".repeat(400)}%"/>
      <numFmt numFmtId="165" formatCode="0.0E+00"/>
    </numFmts>
    <cellXfs count="5">
      <xf numFmtId="0"/><xf numFmtId="2"/><xf numFmtId="3"/><xf numFmtId="164"/><xf numFmtId="165"/>
    </cellXfs>`;

  const cells = [
    [1, "1.005"],
    [1, "-2.675"],
    [1, "0.000000001"],
    [1, "7"],
    [2, "1234.5"],
    [2, "-0.4"],
    [1, "123456789012345678"],
    [3, "0.5"],
    [4, "0.000123"],
    [0, "0.1000000000000000055"],
  ] as const;

  const rows = `<row>${cells.map(([style, stored]) => `<c s="${style}"><v>${stored}</v></c>`).join("")}</row>`;

  assert.deepEqual(
    readWorkbook(workbookOf({ styles, sheets: [{ name: "Log", rows }] })).sheets[0]?.rows[0],
    [
      "1.01",
      "-2.68",
      "0.00",
      "7.00",
      "1235",
      "0",
      "123456789012346000.00",
      "50.000000000000000%",
      "0.000123",
      "0.1",
    ],
  );
});

test("a cell with no saved value shows its formula, or nothing", () => {
  const rows = `<row><c><f>B2*C2</f></c><c><f>D2*E2</f><v></v></c><c t="s"/><c t="b"><v>true</v></c><c t="s"><v></v></c><c><f t="shared" si="0"/></c><c t="str"><f>IF(A9="","",A9*2)</f><v></v></c><c t="str"><f>A1</f><v>kept</v></c></row>`;

  const read = readWorkbook(
    workbookOf({ strings: ["first"], sheets: [{ name: "n".repeat(500), rows }] }),
  ).sheets[0];

  assert.deepEqual(read?.rows, [["=B2*C2", "=D2*E2", "", "TRUE", "", "", "", "kept"]]);
  assert.equal(read?.name.length, 100);
});

test("a workbook written with prefixes or the strict format reads the same", () => {
  const strict = "http://purl.oclc.org/ooxml/spreadsheetml/main";
  const parts = workbookParts({ sheets: [{ name: "Beds", rows: "" }] });

  const prefixed = `<x:worksheet xmlns:x="${strict}" xmlns:other="urn:example"><x:sheetData>
    <x:row><x:c t="inlineStr"><x:is><x:t>Inlet</x:t></x:is></x:c><other:c><x:v>9</x:v></other:c><x:c><x:v><![CDATA[4]]></x:v></x:c></x:row>
    </x:sheetData></x:worksheet>`;

  const read = readWorkbook(packageOf({ ...parts, "xl/worksheets/sheet1.xml": prefixed }));

  assert.deepEqual(read.sheets[0]?.rows, [["Inlet", "4"]]);
});

test("a cell far to the right doesn't widen its row past the columns the table shows", () => {
  const [sheet] = readWorkbook(
    workbookOf({
      sheets: [{ name: "Wide", rows: `<row><c r="A1"><v>1</v></c><c r="XFD1"><v>2</v></c></row>` }],
    }),
  ).sheets;

  assert.deepEqual(sheet?.rows, [["1"]]);
  assert.equal(sheet?.columns, 16_384);

  const [styled] = readWorkbook(
    workbookOf({
      sheets: [
        {
          name: "Styled",
          rows: `<row><c r="A1"><v>1</v></c><c r="B1"><v>2</v></c><c r="CV1" s="0"/><c r="XFD1" s="0"/></row>`,
        },
      ],
    }),
  ).sheets;

  assert.equal(styled?.columns, 2);
});

test("an optional decimal place shows only when it's needed, and a tiny number shows without an exponent", () => {
  const styles = `<numFmts count="1"><numFmt numFmtId="164" formatCode="0.##%"/></numFmts>
    <cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="164"/></cellXfs>`;

  const rows = `<row><c s="1"><v>0.0047</v></c><c s="1"><v>0.5</v></c><c s="1"><v>0.125</v></c><c><v>5.68E-14</v></c><c><v>-2.5e-7</v></c></row>`;

  assert.deepEqual(
    readWorkbook(workbookOf({ styles, sheets: [{ name: "Rates", rows }] })).sheets[0]?.rows,
    [["0.47%", "50%", "12.5%", "0.0000000000000568", "-0.00000025"]],
  );
});

test("a long sheet is cut at whole rows, and the sheets after it share what room is left", () => {
  const long = Array.from(
    { length: 1100 },
    (_, row) =>
      `<row>${Array.from({ length: 100 }, (__, column) => `<c><v>${row * column}</v></c>`).join("")}</row>`,
  ).join("");

  const { sheets } = readWorkbook(
    workbookOf({
      sheets: [
        { name: "First", rows: long },
        { name: "Second", rows: long },
        { name: "Third", rows: long },
      ],
    }),
  );

  assert.deepEqual(
    sheets.map(({ rows, cut }) => [rows.length, cut]),
    [
      [1000, true],
      [1000, true],
      [0, true],
    ],
  );
});

test("one long text used by many cells counts each time it's shown", () => {
  const [sheet] = readWorkbook(
    workbookOf({
      strings: ["reeds ".repeat(5000)],
      sheets: [{ name: "Notes", rows: `<row><c t="s"><v>0</v></c></row>`.repeat(200) }],
    }),
  ).sheets;

  assert.equal(sheet?.rows.length, 66);
  assert.equal(sheet?.cut, true);
});

test("a workbook that defines its own entities, or isn't one, is refused", () => {
  const parts = workbookParts({ sheets: [{ name: "Beds", rows: "" }] });
  const billion = `<!DOCTYPE worksheet [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;">]>`;

  assert.throws(
    () =>
      readWorkbook(
        packageOf({
          ...parts,
          "xl/worksheets/sheet1.xml": `${billion}${sheetOf(`<row><c t="inlineStr"><is><t>&b;</t></is></c></row>`)}`,
        }),
      ),
    /declares a document type/u,
  );
  assert.throws(
    () =>
      readWorkbook(
        packageOf({
          ...parts,
          "xl/worksheets/sheet1.xml": sheetOf(`<row><c><v>&nbsp;</v></c></row>`),
        }),
      ),
    /entity/iu,
  );
  assert.throws(() => readWorkbook(strToU8("not a workbook")), /invalid zip/u);
  assert.throws(() => readWorkbook(packageOf({ "notes.txt": "Nothing here" })), /no workbook/u);
});

const emptySheet = () => packageFiles(workbookParts({ sheets: [{ name: "Beds", rows: "" }] }));

test("a file with more parts than the page can hold is refused", () => {
  const many = Object.fromEntries(
    Array.from({ length: 10_001 }, (_, index) => [`xl/media/${index}.bin`, new Uint8Array(0)]),
  );

  assert.throws(() => readWorkbook(zipSync({ ...many, ...emptySheet() })), /^OfficeTooLarge$/u);
});

test("a part that unpacks to more than the page can hold is refused before it's unpacked", () => {
  const heavy = zipSync({
    ...emptySheet(),
    "xl/worksheets/sheet1.xml": new Uint8Array(100_000_001),
  });

  assert.throws(() => readWorkbook(heavy), /^OfficeTooLarge$/u);
});

test("a file that holds two parts with one name is refused", () => {
  const twice = zipSync({ ...emptySheet(), "XL/Workbook.xml": new Uint8Array(0) });

  assert.throws(() => readWorkbook(twice), /two parts/u);
});
