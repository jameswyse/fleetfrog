import { mostColumns } from "../table/mostColumns.ts";
import { formatNumbered, shownNumber, type CellFormat } from "./cellFormats.ts";
import { childNamed, childrenNamed, eachElement, type XmlElement } from "./eachElement.ts";
import {
  longestSheetName,
  mostCellFormats,
  mostSharedStrings,
  mostSharedText,
  mostSheetCells,
  mostSheets,
  mostSheetsCounted,
  mostSheetText,
  mostWorkbookCells,
  mostWorkbookText,
  officeTooLarge,
} from "./officeLimits.ts";
import {
  mainPart,
  openPackage,
  relationshipsOf,
  type OfficePackage,
  type Relationship,
} from "./openPackage.ts";

import type { SavedSheet, SavedWorkbook } from "./savedWorkbook.ts";

interface Budget {
  cells: number;
  text: number;
}

const isTrue = (value: string | undefined) => value === "1" || value === "true";

const writtenText = (element: XmlElement) =>
  [
    ...childrenNamed(element, "x:t"),
    ...childrenNamed(element, "x:r").flatMap((run) => childrenNamed(run, "x:t")),
  ]
    .map(({ text }) => text)
    .join("");

function sharedStrings(part: Uint8Array | undefined) {
  const strings: Array<string> = [];
  let characters = 0;

  if (part !== undefined) {
    eachElement(part, ["x:sst", "x:si"], (item) => {
      const text = writtenText(item);

      characters += text.length;
      strings.push(text);

      if (strings.length > mostSharedStrings || characters > mostSharedText) {
        throw officeTooLarge;
      }

      return true;
    });
  }

  return strings;
}

function cellFormats(part: Uint8Array | undefined) {
  const custom = new Map<number, string>();
  const formats: Array<CellFormat> = [];

  if (part !== undefined) {
    eachElement(part, ["x:styleSheet", "x:numFmts", "x:numFmt"], ({ attributes }) => {
      custom.set(Number(attributes.get("numFmtId")), attributes.get("formatCode") ?? "");

      return custom.size < mostCellFormats;
    });

    eachElement(part, ["x:styleSheet", "x:cellXfs", "x:xf"], ({ attributes }) => {
      formats.push(formatNumbered(Number(attributes.get("numFmtId") ?? 0), custom));

      return formats.length < mostCellFormats;
    });
  }

  return formats;
}

function columnOf(reference: string | undefined, next: number) {
  const [letters] = /^[A-Z]{1,3}/u.exec(reference ?? "") ?? [];

  if (letters === undefined) {
    return next;
  }

  let column = 0;

  for (let place = 0; place < letters.length; place += 1) {
    column = column * 26 + letters.charCodeAt(place) - 64;
  }

  return column - 1;
}

interface Workings {
  readonly strings: ReadonlyArray<string>;
  readonly formats: ReadonlyArray<CellFormat>;
  readonly from1904: boolean;
}

function shownCell(cell: XmlElement, { strings, formats, from1904 }: Workings) {
  const type = cell.attributes.get("t") ?? "n";
  const saved = childNamed(cell, "x:v");
  const stored = saved?.text ?? "";

  if (stored === "" && type !== "inlineStr") {
    const isBlankResult = saved !== undefined && type === "str";
    const formula = isBlankResult ? "" : (childNamed(cell, "x:f")?.text ?? "");

    return formula === "" ? "" : `=${formula}`;
  }

  switch (type) {
    case "s":
      return strings[Number(stored)] ?? "";
    case "inlineStr":
      return writtenText(childNamed(cell, "x:is") ?? cell);
    case "b":
      return isTrue(stored) ? "TRUE" : "FALSE";
    case "n":
      return shownNumber(stored, {
        format: formats[Number(cell.attributes.get("s") ?? 0)] ?? { shows: "number" },
        from1904,
      });
    default:
      return stored;
  }
}

function readSheet(part: Uint8Array, workings: Workings, left: Budget) {
  const rows: Array<Array<string>> = [];

  const room = {
    cells: Math.min(left.cells, mostSheetCells),
    text: Math.min(left.text, mostSheetText),
  };

  let columns = 0;
  let cut = false;

  eachElement(part, ["x:worksheet", "x:sheetData", "x:row"], (saved) => {
    const row: Array<string> = [];
    let next = 0;
    let text = 0;

    for (const cell of childrenNamed(saved, "x:c")) {
      const column = columnOf(cell.attributes.get("r"), next);
      const shown = column < mostColumns ? shownCell(cell, workings) : "";

      next = column + 1;

      if (column < mostColumns ? shown !== "" : cell.children.length > 0) {
        columns = Math.max(columns, next);
      }

      if (shown !== "") {
        while (row.length < column) {
          row.push("");
        }

        row[column] = shown;
        text += shown.length;
      }
    }

    if (row.length === 0) {
      return true;
    }

    if (row.length > room.cells || text > room.text) {
      cut = true;

      return false;
    }

    room.cells -= row.length;
    room.text -= text;
    left.cells -= row.length;
    left.text -= text;
    rows.push(row);

    return true;
  });

  const indent = rows.reduce(
    (least, row) =>
      Math.min(
        least,
        row.findIndex((cell) => cell !== ""),
      ),
    rows.length === 0 ? 0 : Infinity,
  );

  return {
    rows: indent > 0 ? rows.map((row) => row.slice(indent)) : rows,
    columns: columns - indent,
    cut,
  };
}

function listedSheets({ part }: OfficePackage, workbook: string) {
  const sheets: Array<{ readonly name: string; readonly relationship: string }> = [];
  let from1904 = false;
  const saved = part(workbook);

  if (saved === undefined) {
    throw new Error("The file has no workbook.");
  }

  eachElement(saved, ["x:workbook", "x:workbookPr"], ({ attributes }) => {
    from1904 = isTrue(attributes.get("date1904"));

    return false;
  });

  eachElement(saved, ["x:workbook", "x:sheets", "x:sheet"], ({ attributes }) => {
    if ((attributes.get("state") ?? "visible") === "visible") {
      sheets.push({
        name: (attributes.get("name") ?? "").slice(0, longestSheetName),
        relationship: attributes.get("r:id") ?? "",
      });
    }

    return sheets.length < mostSheetsCounted;
  });

  return { sheets, from1904 };
}

export function readWorkbook(file: Uint8Array): SavedWorkbook {
  const opened = openPackage(file);
  const workbook = mainPart(opened);

  if (workbook === undefined) {
    throw new Error("The file has no workbook.");
  }

  const { sheets, from1904 } = listedSheets(opened, workbook);
  const related = relationshipsOf(opened, workbook);

  const partOf = (relationship: Relationship | undefined) =>
    relationship === undefined || relationship.isOutside
      ? undefined
      : opened.part(relationship.target);

  const partOfType = (type: string) =>
    partOf([...related.values()].find((other) => other.type === type));

  const workings = {
    strings: sharedStrings(partOfType("sharedStrings")),
    formats: cellFormats(partOfType("styles")),
    from1904,
  };

  const left = { cells: mostWorkbookCells, text: mostWorkbookText };

  const read = sheets.slice(0, mostSheets).map(({ name, relationship }): SavedSheet => {
    const part = partOf(related.get(relationship));

    return part === undefined
      ? { name, rows: [], columns: 0, cut: false }
      : { name, ...readSheet(part, workings, left) };
  });

  if (read.length === 0) {
    throw new Error("The workbook has no sheets to show.");
  }

  return { sheets: read, unlisted: sheets.length - read.length };
}
