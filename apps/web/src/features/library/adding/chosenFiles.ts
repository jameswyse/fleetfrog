import { Schema } from "effect";

import { formatBytes } from "#/ui/formatBytes.ts";
import { FilePath, maximumFiles } from "@fleetfrog/protocol/library/libraryFiles";
import { longestTitle } from "@fleetfrog/protocol/library/libraryItem";

const isUsableName = Schema.is(FilePath);

const nameOnDisk = ({ name }: File) => name.normalize("NFC").toLowerCase();

export function titleFrom([first]: readonly File[]) {
  return first === undefined
    ? ""
    : (first.name.replace(/(.)\.[^.]*$/u, "$1") || first.name).trim().slice(0, longestTitle);
}

export function describeProblems(files: readonly File[], largest: number | null) {
  const taken = new Set<string>();

  return files.map((file) => {
    const name = nameOnDisk(file);
    const repeated = taken.has(name);
    taken.add(name);

    if (repeated) {
      return "Another file has the same name. Remove one of the duplicates.";
    }

    if (largest !== null && file.size > largest) {
      return `Too large. The maximum upload size is ${formatBytes(largest)}.`;
    }

    return isUsableName(file.name) ? null : "Rename this file, then choose it again.";
  });
}

export function whyNotReady(files: readonly File[], largest: number | null) {
  if (files.length === 0) {
    return "Choose at least one file.";
  }

  if (files.length > maximumFiles) {
    return `An item can have up to ${maximumFiles.toLocaleString()} files. Remove some to continue.`;
  }

  const refused = describeProblems(files, largest).filter((problem) => problem !== null).length;

  return refused === 0
    ? null
    : refused === 1
      ? "Remove the file that can't be saved."
      : `Remove the ${refused.toLocaleString()} files that can't be saved.`;
}
