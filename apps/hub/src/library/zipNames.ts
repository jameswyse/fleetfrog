import { isInGitFolder } from "@fleetfrog/protocol/library/libraryFiles";
import { extensionOf, freeName, nameKey } from "@fleetfrog/protocol/library/libraryNames";

const reservedOnWindows = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³]) *(?:\.|$)/iu;
const invalidCharacters = /[\p{C}<>:"/\\|?*]/gu;
const longestComponentBytes = 240;

function zipName(name: string, folder: boolean, empty = "Unnamed") {
  const plain = name
    .toWellFormed()
    .replace(invalidCharacters, "_")
    .replace(/[ .]+$/u, "");

  const extension = folder ? "" : extensionOf(plain);
  const stem = plain.slice(0, plain.length - extension.length);
  const room = longestComponentBytes - Buffer.byteLength(extension);
  let bytes = 0;
  let short = "";

  for (const character of stem) {
    bytes += Buffer.byteLength(character);

    if (bytes > room) {
      break;
    }

    short += character;
  }

  const trimmed = (short + extension).replace(/[ .]+$/u, "") || empty;

  return reservedOnWindows.test(trimmed) || isInGitFolder(trimmed) ? `_${trimmed}` : trimmed;
}

export const zipRootName = (name: string) => zipName(name, true, "Library folder");

const zipKey = (name: string) => nameKey(name.toUpperCase());

interface Directory {
  readonly path: string;
  readonly children: Map<string, Directory>;
  readonly taken: Set<string>;
}

const directory = (path: string): Directory => ({ path, children: new Map(), taken: new Set() });

function allocate(parent: Directory, name: string, folder: boolean) {
  const free = freeName(zipName(name, folder), { taken: parent.taken, folder, key: zipKey });
  parent.taken.add(zipKey(free));

  return `${parent.path}/${free}`;
}

export function zipPaths(folder: string) {
  const root = directory(folder);

  return (segments: readonly string[]) => {
    let parent = root;

    for (const name of segments.slice(0, -1)) {
      const key = nameKey(name);
      let child = parent.children.get(key);

      if (!child) {
        child = directory(allocate(parent, name, true));
        parent.children.set(key, child);
      }

      parent = child;
    }

    return allocate(parent, segments.at(-1) ?? "", false);
  };
}
