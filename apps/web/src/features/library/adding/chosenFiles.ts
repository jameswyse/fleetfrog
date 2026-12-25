import { Schema } from "effect";

import { formatBytes } from "#/ui/formatBytes.ts";
import { FilePath, maximumFiles } from "@fleetfrog/protocol/library/libraryFiles";
import { longestTitle } from "@fleetfrog/protocol/library/libraryItem";

export const ChosenFile = Schema.Struct({ path: Schema.String, file: Schema.File });
export type ChosenFile = typeof ChosenFile.Type;

export const Choice = Schema.Struct({
  files: Schema.Array(ChosenFile),
  leftOut: Schema.Boolean,
});
export type Choice = typeof Choice.Type;

export const tooManyFiles = `An item can have up to ${maximumFiles.toLocaleString()} files. Choose fewer, or a smaller folder.`;

const isUsablePath = Schema.is(FilePath);

export const isHidden = (name: string) => name.startsWith(".");

const pathOnDisk = (path: string) => path.normalize("NFC").toLowerCase();

const foldersAround = (path: string) => {
  const names = path.split("/");

  return names.slice(1).map((_, index) => names.slice(0, index + 1).join("/"));
};

const folderOf = ({ path }: ChosenFile) => path.slice(0, Math.max(path.lastIndexOf("/"), 0));

const byName = (left: string, right: string) =>
  left.localeCompare(right, undefined, { numeric: true });

export const inOrder = (files: readonly ChosenFile[]): readonly ChosenFile[] => [
  ...files.filter((file) => folderOf(file) === ""),
  ...files
    .filter((file) => folderOf(file) !== "")
    .toSorted(
      (left, right) => byName(folderOf(left), folderOf(right)) || byName(left.path, right.path),
    ),
];

export function filesFromInput(chosen: readonly File[]): Choice {
  const files = chosen.flatMap((file) => {
    const path = file.webkitRelativePath || file.name;

    return path.split("/").slice(1).some(isHidden) ? [] : [{ path, file }];
  });

  return { files: inOrder(files), leftOut: files.length < chosen.length };
}

function sharedFolder(files: readonly ChosenFile[]) {
  const [folder = "", ...inside] = files[0]?.path.split("/") ?? [];

  return inside.length > 0 && files.every(({ path }) => path.startsWith(`${folder}/`))
    ? folder
    : null;
}

export function placeFiles(files: readonly ChosenFile[]): readonly ChosenFile[] {
  const folder = sharedFolder(files);

  return folder === null
    ? files
    : files.map(({ path, file }) => ({ path: path.slice(folder.length + 1), file }));
}

export function titleFrom(files: readonly ChosenFile[]) {
  const name = files[0]?.file.name ?? "";
  const title = sharedFolder(files) ?? (name.replace(/(.)\.[^.]*$/u, "$1") || name);

  return title.trim().slice(0, longestTitle);
}

export function describeProblems(files: readonly ChosenFile[], largest: number | null) {
  const taken = new Set(files.flatMap(({ path }) => foldersAround(pathOnDisk(path))));

  return files.map(({ path, file }) => {
    const place = pathOnDisk(path);
    const repeated = taken.has(place);
    taken.add(place);

    if (repeated) {
      return "Another file or folder has the same name. Remove one of them.";
    }

    if (largest !== null && file.size > largest) {
      return `Too large. The maximum upload size is ${formatBytes(largest)}.`;
    }

    return isUsablePath(path) ? null : "Rename this file, then choose it again.";
  });
}

export function whyNotReady(files: readonly ChosenFile[], largest: number | null) {
  if (files.length === 0) {
    return "Choose at least one file.";
  }

  const refused = describeProblems(files, largest).filter((problem) => problem !== null).length;

  return refused === 0
    ? null
    : refused === 1
      ? "Remove the file that can't be saved."
      : `Remove the ${refused.toLocaleString()} files that can't be saved.`;
}
