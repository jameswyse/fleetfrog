import { decodedAddress } from "#/ui/decodedAddress.ts";

import type { ShownFile } from "@fleetfrog/protocol/library/shownItem";

export function fileBeside(files: ReadonlyArray<ShownFile>, document: string, url: string) {
  if (/^(?:[a-z][a-z\d+.-]*:|\/|\\|#|\?)/iu.test(url)) {
    return undefined;
  }

  const folders = document.split("/").slice(0, -1);

  for (const name of decodedAddress(url.replace(/[?#].*$/su, "")).split("/")) {
    if (name === "..") {
      if (folders.pop() === undefined) {
        return undefined;
      }
    } else if (name !== "." && name !== "") {
      folders.push(name);
    }
  }

  const path = folders.join("/");

  return files.find((file) => file.path === path);
}
