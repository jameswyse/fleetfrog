import { officeTooLarge } from "./officeLimits.ts";
import { readWordDocument } from "./readWordDocument.ts";
import { readWorkbook } from "./readWorkbook.ts";

import type { OfficeFile, OfficeRequest } from "./officeFile.ts";

function read({ bytes, format }: OfficeRequest): typeof OfficeFile.Encoded {
  const file = new Uint8Array(bytes);

  try {
    return format === "docx"
      ? { _tag: "Document", ...readWordDocument(file) }
      : { _tag: "Workbook", ...readWorkbook(file) };
  } catch (cause) {
    return { _tag: cause === officeTooLarge ? "TooLarge" : "Unreadable" };
  }
}

addEventListener("message", ({ data }: MessageEvent<OfficeRequest>) => {
  postMessage(read(data));
});
