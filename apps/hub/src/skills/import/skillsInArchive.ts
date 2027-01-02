import path from "node:path/posix";

import { Result, Schema } from "effect";

import {
  largestTextFile,
  maximumSkillBytes,
  maximumSkillFiles,
  skillEntryFile,
  SkillFilePath,
  SkillName,
} from "@fleetfrog/protocol/skills/skillSet";

import { readEntry } from "../skillItem.ts";

import type { ArchiveEntry } from "./githubArchive.ts";

export interface ArchiveFile {
  readonly path: string;
  readonly from: ArchiveEntry;
}

export interface ArchiveSkill {
  readonly path: string;
  readonly name: string;
  readonly description: string | null;
  readonly files: readonly ArchiveFile[];
  readonly size: number;
  readonly problem: string | null;
}

const isName: (name: string) => boolean = Schema.is(SkillName);
const isFilePath = Schema.is(SkillFilePath);

const lfsPointer = new TextEncoder().encode("version https://git-lfs.github.com/spec/v1");

const isLfsPointer = (data: Uint8Array | null) =>
  data !== null && data.length < 1024 && lfsPointer.every((byte, index) => data[index] === byte);

const under = (folder: string, file: string) => folder === "" || file.startsWith(`${folder}/`);

const within = (folder: string, file: string) =>
  folder === "" ? file : file.slice(folder.length + 1);

export const keptToFind = (file: string, size: number) =>
  path.basename(file) === skillEntryFile ? size <= largestTextFile : size <= 512;

export const isInFolders = (folders: readonly string[]) => (file: string, size: number) =>
  size <= maximumSkillBytes && folders.some((folder) => under(folder, file));

function ancestorsOf(file: string) {
  const names = file.split("/");

  return names.slice(1).map((_, index) => names.slice(0, index + 1).join("/"));
}

type Reached =
  | { readonly file: ArchiveEntry }
  | { readonly folder: string; readonly seen: ReadonlySet<string> };

export function skillsInArchive(
  repository: string,
  entries: readonly ArchiveEntry[],
): readonly ArchiveSkill[] {
  const byPath = new Map(entries.map((entry) => [entry.path, entry]));
  const folders = new Set(entries.flatMap(({ path: file }) => ancestorsOf(file)));

  function reach(entry: ArchiveEntry, before: ReadonlySet<string>): Result.Result<Reached, string> {
    const seen = new Set(before);
    let current = entry;

    for (;;) {
      if (current.kind === "file") {
        return Result.succeed({ file: current });
      }

      if (current.kind === "other" || current.target === null) {
        return Result.fail(
          `${current.path} isn’t a file, a folder or a link, so it can’t be copied.`,
        );
      }

      const target = path.normalize(path.join(path.dirname(current.path), current.target));

      if (path.isAbsolute(current.target) || target === ".." || target.startsWith("../")) {
        return Result.fail(`${current.path} links to a file outside the repository.`);
      }

      if (seen.has(current.path) || seen.size >= 16) {
        return Result.fail(`${entry.path} is a link that never reaches a file.`);
      }

      seen.add(current.path);
      const found = byPath.get(target);

      if (found) {
        current = found;
      } else {
        return folders.has(target)
          ? Result.succeed({ folder: target, seen })
          : Result.fail(`${current.path} links to ${target}, which isn’t in the repository.`);
      }
    }
  }

  function filesUnder(
    folder: string,
    members: readonly ArchiveEntry[],
    seen: ReadonlySet<string>,
  ): Result.Result<readonly ArchiveFile[], string> {
    const files: ArchiveFile[] = [];

    for (const member of members) {
      if (!under(folder, member.path)) {
        continue;
      }

      const at = within(folder, member.path);
      const reached = reach(member, seen);

      if (Result.isFailure(reached)) {
        return Result.fail(reached.failure);
      }

      if ("file" in reached.success) {
        files.push({ path: at, from: reached.success.file });
        continue;
      }

      const inside = filesUnder(reached.success.folder, entries, reached.success.seen);

      if (Result.isFailure(inside)) {
        return inside;
      }

      for (const file of inside.success) {
        files.push({ path: path.join(at, file.path), from: file.from });
      }
    }

    return Result.succeed(files);
  }

  const skillFolders = entries.flatMap(({ path: file, kind }) =>
    path.basename(file) === skillEntryFile && kind !== "other"
      ? [path.dirname(file) === "." ? "" : path.dirname(file)]
      : [],
  );

  return skillFolders.map((folder) => {
    const nested = skillFolders.filter((other) => other !== folder && under(folder, other));
    const fallback = folder === "" ? (repository.split("/")[1] ?? "") : path.basename(folder);

    const unfinished = (problem: string): ArchiveSkill => ({
      path: folder,
      name: fallback,
      description: null,
      files: [],
      size: 0,
      problem,
    });

    const members = entries.filter(
      ({ path: file }) => under(folder, file) && !nested.some((other) => under(other, file)),
    );

    const followed = filesUnder(folder, members, new Set());

    if (Result.isFailure(followed)) {
      return unfinished(followed.failure);
    }

    const files = followed.success;
    const entry = files.find((file) => file.path === skillEntryFile)?.from.data;
    const read = entry ? readEntry(entry) : null;
    const name = read && isName(read.name) ? read.name : fallback;
    const usable = isName(name);
    const size = files.reduce((total, { from }) => total + from.size, 0);
    const unstorable = files.find((file) => !isFilePath(file.path));
    const placeholder = files.find(({ from }) => isLfsPointer(from.data));

    const problem = () => {
      if (!read) {
        return `${skillEntryFile} doesn’t start with a name and description between --- lines.`;
      }

      if (!usable) {
        return `Its name, ${name}, can’t be used. A name has lowercase letters, numbers and single hyphens.`;
      }

      if (files.length > maximumSkillFiles) {
        return `It has ${files.length.toLocaleString("en")} files, and a skill can have up to ${maximumSkillFiles}.`;
      }

      if (size > maximumSkillBytes) {
        return "It’s over 16 MiB, the most a skill can hold.";
      }

      if (unstorable) {
        return `FleetFrog can’t store a file at ${unstorable.path}.`;
      }

      return placeholder
        ? `${placeholder.path} is stored with Git LFS, which FleetFrog can’t read.`
        : null;
    };

    return {
      path: folder,
      name,
      description: read?.description ?? null,
      files,
      size,
      problem: problem(),
    };
  });
}
