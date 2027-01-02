import { officeTooLarge } from "./officeLimits.ts";
import { readWorkbook } from "./readWorkbook.ts";

import type { OfficeFile, OfficeRequest } from "./officeFile.ts";

function read({ bytes }: OfficeRequest): OfficeFile {
  try {
    return { _tag: "Workbook", ...readWorkbook(new Uint8Array(bytes)) };
  } catch (cause) {
    return { _tag: cause === officeTooLarge ? "TooLarge" : "Unreadable" };
  }
}

addEventListener("message", ({ data }: MessageEvent<OfficeRequest>) => {
  postMessage(read(data));
});
