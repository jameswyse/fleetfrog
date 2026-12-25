import { fileBeside } from "../fileBeside.ts";

import type { ShownFile } from "@fleetfrog/protocol/library/shownItem";

export function pictureBeside(files: ReadonlyArray<ShownFile>, document: string, url: string) {
  const file = fileBeside(files, document, url);

  return file?.mediaType.startsWith("image/") && !file.missing ? file : undefined;
}
