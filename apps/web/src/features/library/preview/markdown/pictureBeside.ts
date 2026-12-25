import { fileBeside } from "../fileBeside.ts";

import type { PreviewFile } from "../previewFile.ts";

export function pictureBeside(files: ReadonlyArray<PreviewFile>, document: string, url: string) {
  const file = fileBeside(files, document, url);

  return file?.mediaType.startsWith("image/") && !file.missing ? file : undefined;
}
