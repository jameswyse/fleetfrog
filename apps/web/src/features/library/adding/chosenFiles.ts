import { Schema } from "effect";

import { formatBytes } from "#/ui/formatBytes.ts";
import { FilePath, maximumFiles } from "@fleetfrog/protocol/library/libraryFiles";
import { longestTitle } from "@fleetfrog/protocol/library/libraryItem";

const isUsableName = Schema.is(FilePath);

const nameOnDisk = ({ name }: File) => name.normalize("NFC").toLowerCase();

export function withFiles(chosen: readonly File[], added: readonly File[]) {
  return [...new Map([...chosen, ...added].map((file) => [nameOnDisk(file), file])).values()];
}

export function titleFrom([first]: readonly File[]) {
  return first === undefined
    ? ""
    : (first.name.replace(/(.)\.[^.]*$/u, "$1") || first.name).trim().slice(0, longestTitle);
}

export function describeProblem({ name, size }: File, largest: number | null) {
  if (largest !== null && size > largest) {
    return `Too large. The limit is ${formatBytes(largest)}.`;
  }

  return isUsableName(name) ? null : "Rename this file, then choose it again.";
}

export function whyNotReady(files: readonly File[], largest: number | null) {
  if (files.length === 0) {
    return "Choose at least one file.";
  }

  if (files.length > maximumFiles) {
    return `An item can have up to ${maximumFiles.toLocaleString()} files. Remove some to continue.`;
  }

  const refused = files.filter((file) => describeProblem(file, largest) !== null).length;

  return refused === 0
    ? null
    : refused === 1
      ? "Remove the file that can’t be added."
      : `Remove the ${refused.toLocaleString()} files that can’t be added.`;
}
