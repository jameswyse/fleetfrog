import { Schema } from "effect";

import { SavedWordDocument } from "./savedWordDocument.ts";
import { SavedWorkbook } from "./savedWorkbook.ts";

export const OfficeFormat = Schema.Literals(["xlsx", "docx"]);
export type OfficeFormat = typeof OfficeFormat.Type;

export interface OfficeRequest {
  readonly bytes: ArrayBuffer;
  readonly format: OfficeFormat;
}

export const OfficeFile = Schema.TaggedUnion({
  Workbook: SavedWorkbook.fields,
  Document: SavedWordDocument.fields,
  TooLarge: {},
  Unreadable: {},
});
export type OfficeFile = typeof OfficeFile.Type;
