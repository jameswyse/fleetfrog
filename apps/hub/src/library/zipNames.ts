import { isInGitFolder } from "@fleetfrog/protocol/library/libraryFiles";
import { freeName, nameKey } from "@fleetfrog/protocol/library/libraryNames";

const reservedOnWindows = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³]) *(?:\.|$)/iu;
const invalidCharacters = /[\p{C}<>:"/\\|?*]/gu;
const longestComponentBytes = 240;

function zipName(name: string, empty = "Unnamed") {
  const plain = name.toWellFormed().replace(invalidCharacters, "_");
  let bytes = 0;
  let short = "";

  for (const character of plain) {
    bytes += Buffer.byteLength(character);

    if (bytes > longestComponentBytes) {
      break;
    }

    short += character;
  }

  const trimmed = short.replace(/[ .]+$/u, "") || empty;

  return reservedOnWindows.test(trimmed) || isInGitFolder(trimmed) ? `_${trimmed}` : trimmed;
}

export const zipRootName = (name: string) => zipName(name, "Library folder");

const zipKey = (name: string) => nameKey(name.toUpperCase());

interface Directory {
  readonly path: string;
  readonly children: Map<string, Directory>;
  readonly taken: Set<string>;
}

const directory = (path: string): Directory => ({ path, children: new Map(), taken: new Set() });

function allocate(parent: Directory, name: string, folder: boolean) {
  const free = freeName(zipName(name), { taken: parent.taken, folder, key: zipKey });
  parent.taken.add(zipKey(free));

  return `${parent.path}/${free}`;
}

export function zipPaths(folder: string) {
  const root = directory(folder);

  return (segments: readonly string[]) => {
    let parent = root;

    for (const name of segments.slice(0, -1)) {
      let child = parent.children.get(name);

      if (!child) {
        child = directory(allocate(parent, name, true));
        parent.children.set(name, child);
      }

      parent = child;
    }

    return allocate(parent, segments.at(-1) ?? "", false);
  };
}
