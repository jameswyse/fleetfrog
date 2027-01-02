import { strToU8, zipSync } from "fflate";

const sheetNamespace = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const linkNamespace = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const packageLinks = "http://schemas.openxmlformats.org/package/2006/relationships";

export const packageOf = (parts: Readonly<Record<string, string>>) =>
  zipSync(Object.fromEntries(Object.entries(parts).map(([name, xml]) => [name, strToU8(xml)])));

const linksOf = (links: ReadonlyArray<readonly [id: string, type: string, target: string]>) =>
  `<Relationships xmlns="${packageLinks}">${links
    .map(
      ([id, type, target]) =>
        `<Relationship Id="${id}" Type="${linkNamespace}/${type}" Target="${target}"/>`,
    )
    .join("")}</Relationships>`;

export const sheetOf = (rows: string) =>
  `<worksheet xmlns="${sheetNamespace}"><sheetData>${rows}</sheetData></worksheet>`;

const storedNumber = /^-?\d+(?:\.\d+)?$/u;

export const rowsOf = (rows: ReadonlyArray<ReadonlyArray<string>>) =>
  rows
    .map(
      (row) =>
        `<row>${row
          .map((cell) =>
            storedNumber.test(cell)
              ? `<c><v>${cell}</v></c>`
              : `<c t="inlineStr"><is><t>${cell}</t></is></c>`,
          )
          .join("")}</row>`,
    )
    .join("");

export const stringsOf = (strings: ReadonlyArray<string>) =>
  `<sst xmlns="${sheetNamespace}">${strings.map((text) => `<si><t>${text}</t></si>`).join("")}</sst>`;

export function workbookParts({
  sheets,
  strings = [],
  styles,
  settings = "",
}: {
  readonly sheets: ReadonlyArray<{
    readonly name: string;
    readonly rows: string;
    readonly state?: string;
  }>;
  readonly strings?: ReadonlyArray<string>;
  readonly styles?: string;
  readonly settings?: string;
}) {
  const listed = sheets
    .map(
      ({ name, state }, index) =>
        `<sheet name="${name}" sheetId="${index + 1}" r:id="rId${index + 1}"${state ? ` state="${state}"` : ""}/>`,
    )
    .join("");

  return {
    "_rels/.rels": linksOf([["rId1", "officeDocument", "xl/workbook.xml"]]),
    "xl/workbook.xml": `<workbook xmlns="${sheetNamespace}" xmlns:r="${linkNamespace}">${settings}<sheets>${listed}</sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": linksOf([
      ...sheets.map(
        (_, index) => [`rId${index + 1}`, "worksheet", `worksheets/sheet${index + 1}.xml`] as const,
      ),
      ["rIdStrings", "sharedStrings", "sharedStrings.xml"],
      ["rIdStyles", "styles", "/xl/styles.xml"],
    ]),
    "xl/sharedStrings.xml": stringsOf(strings),
    ...(styles !== undefined && {
      "xl/styles.xml": `<styleSheet xmlns="${sheetNamespace}">${styles}</styleSheet>`,
    }),
    ...Object.fromEntries(
      sheets.map(({ rows }, index) => [`xl/worksheets/sheet${index + 1}.xml`, sheetOf(rows)]),
    ),
  };
}

export const workbookOf = (workbook: Parameters<typeof workbookParts>[0]) =>
  packageOf(workbookParts(workbook));
