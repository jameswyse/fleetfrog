import { File, FileCode, FileImage, FileText } from "lucide";

import { isText, mediaTypeOf } from "@fleetfrog/protocol/library/libraryFiles";

export function fileIcon(path: string) {
  const type = mediaTypeOf(path);

  if (type.startsWith("image/")) {
    return FileImage;
  }

  if (type === "text/markdown" || type === "text/plain") {
    return FileText;
  }

  return isText(type) || /\.(?:sh|py|rb|js|mjs|ts|pl|lua|ps1|bash|zsh|fish)$/iu.test(path)
    ? FileCode
    : File;
}
