import type { LibraryItem } from "@fleetfrog/protocol/library/libraryItem";

export type ItemFile = LibraryItem["shown"]["files"][number];

function decoded(path: string) {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

export function fileBeside(files: ReadonlyArray<ItemFile>, document: string, url: string) {
  if (/^(?:[a-z][a-z\d+.-]*:|\/|\\|#|\?)/iu.test(url)) {
    return undefined;
  }

  const folders = document.split("/").slice(0, -1);

  for (const name of decoded(url.replace(/[?#].*$/su, "")).split("/")) {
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
