import path from "node:path/posix";

import { Result, Schema } from "effect";

import { filesOf } from "@fleetfrog/protocol/library/libraryFiles";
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

interface Folder {
  readonly path: string;
  readonly parent: Folder | null;
  readonly entries: Map<string, ArchiveEntry>;
  readonly folders: Map<string, Folder>;
}

interface Walk {
  readonly files: ArchiveFile[];
  readonly open: Set<Folder>;
  readonly allowed: number;
  steps: number;
}

type Reached = { readonly file: ArchiveEntry } | { readonly folder: Folder };

export const maximumRepositorySteps = 200_000;
const maximumSkillSteps = 20_000;
const maximumLinkHops = 40;
const maximumDepth = 32;

const tooManyFiles = `It has over ${maximumSkillFiles} files, the most a skill can hold.`;
const tooManyLinks = "Its links lead to more files and folders than FleetFrog follows.";
const tooDeep = "Its folders go deeper than FleetFrog follows.";

const isName: (name: string) => boolean = Schema.is(SkillName);
const isFilePath = Schema.is(SkillFilePath);
const fitInOneFolder = Schema.is(filesOf(Schema.Struct({ path: Schema.String })));

const lfsPointer = new TextEncoder().encode("version https://git-lfs.github.com/spec/v1");

const isLfsPointer = (data: Uint8Array | null) =>
  data !== null && data.length < 1024 && lfsPointer.every((byte, index) => data[index] === byte);

export const keptToFind = (file: string, size: number) =>
  path.basename(file) === skillEntryFile ? size <= largestTextFile : size <= 512;

function treeOf(entries: readonly ArchiveEntry[]) {
  const root: Folder = { path: "", parent: null, entries: new Map(), folders: new Map() };
  const repeated = new Set<ArchiveEntry>();

  for (const entry of entries) {
    const names = entry.path.split("/");
    const last = names.pop() ?? "";
    let folder = root;

    for (const name of names) {
      const next: Folder = folder.folders.get(name) ?? {
        path: folder.path === "" ? name : `${folder.path}/${name}`,
        parent: folder,
        entries: new Map(),
        folders: new Map(),
      };

      folder.folders.set(name, next);
      folder = next;
    }

    if (folder.entries.has(last)) {
      repeated.add(entry);
    }

    folder.entries.set(last, entry);
  }

  return { root, repeated };
}

const isSkillFolder = ({ entries }: Folder) => {
  const entry = entries.get(skillEntryFile);

  return entry !== undefined && entry.kind !== "other";
};

function skillFoldersIn(root: Folder) {
  const found: Folder[] = [];
  const waiting = [root];

  for (let folder = waiting.pop(); folder !== undefined; folder = waiting.pop()) {
    if (isSkillFolder(folder)) {
      found.push(folder);
    }

    for (const child of [...folder.folders.values()].toReversed()) {
      waiting.push(child);
    }
  }

  return found;
}

const isSpent = (walk: Walk) => (walk.steps += 1) > walk.allowed;

const missing = (link: ArchiveEntry, folder: Folder, names: readonly string[]) =>
  Result.fail(
    `${link.path} links to ${path.join(folder.path, ...names)}, which isn’t in the repository.`,
  );

function follow(
  link: ArchiveEntry,
  home: Folder,
  walk: Walk,
  hops: number,
): Result.Result<Reached, string> {
  if (link.kind !== "link" || link.target === null) {
    return Result.fail(`${link.path} isn’t a file, a folder or a link, so it can’t be copied.`);
  }

  if (hops >= maximumLinkHops) {
    return Result.fail(`${link.path} is a link that never reaches a file.`);
  }

  const outside = Result.fail(`${link.path} links to a file outside the repository.`);

  if (path.isAbsolute(link.target)) {
    return outside;
  }

  const names = link.target.split("/").filter((name) => name !== "" && name !== ".");
  const namesFolder = /\/\.?$/u.test(link.target);
  let folder = home;

  for (const [index, name] of names.entries()) {
    if (isSpent(walk)) {
      return Result.fail(tooManyLinks);
    }

    if (name === "..") {
      if (folder.parent === null) {
        return outside;
      }

      folder = folder.parent;
      continue;
    }

    const entry = folder.entries.get(name);
    const child = folder.folders.get(name);

    if (entry === undefined) {
      if (child === undefined) {
        return missing(link, folder, names.slice(index));
      }

      folder = child;
      continue;
    }

    const reached: Result.Result<Reached, string> =
      entry.kind === "file"
        ? Result.succeed({ file: entry })
        : follow(entry, folder, walk, hops + 1);

    if (Result.isFailure(reached)) {
      return reached;
    }

    if ("file" in reached.success) {
      return index === names.length - 1 && !namesFolder
        ? reached
        : missing(link, folder, names.slice(index));
    }

    folder = reached.success.folder;
  }

  return Result.succeed({ folder });
}

function gather(folder: Folder, at: string, depth: number, walk: Walk): string | null {
  if (depth > maximumDepth) {
    return tooDeep;
  }

  walk.open.add(folder);

  for (const [name, entry] of folder.entries) {
    if (isSpent(walk)) {
      return tooManyLinks;
    }

    const reached: Result.Result<Reached, string> =
      entry.kind === "file" ? Result.succeed({ file: entry }) : follow(entry, folder, walk, 0);

    if (Result.isFailure(reached)) {
      return reached.failure;
    }

    if ("file" in reached.success) {
      walk.files.push({ path: path.join(at, name), from: reached.success.file });

      if (walk.files.length > maximumSkillFiles) {
        return tooManyFiles;
      }

      continue;
    }

    if (walk.open.has(reached.success.folder)) {
      return `${entry.path} links to a folder that contains it.`;
    }

    const problem = gather(reached.success.folder, path.join(at, name), depth + 1, walk);

    if (problem !== null) {
      return problem;
    }
  }

  for (const [name, child] of folder.folders) {
    if (isSpent(walk)) {
      return tooManyLinks;
    }

    const problem = isSkillFolder(child)
      ? null
      : gather(child, path.join(at, name), depth + 1, walk);

    if (problem !== null) {
      return problem;
    }
  }

  walk.open.delete(folder);

  return null;
}

export function skillsInArchive(
  repository: string,
  entries: readonly ArchiveEntry[],
): readonly ArchiveSkill[] {
  const { root, repeated } = treeOf(entries);
  const entriesRead = new Map<ArchiveEntry, ReturnType<typeof readEntry>>();
  let stepsLeft = maximumRepositorySteps;

  const readOnce = (entry: ArchiveEntry, data: Uint8Array) => {
    if (!entriesRead.has(entry)) {
      entriesRead.set(entry, readEntry(data));
    }

    return entriesRead.get(entry) ?? null;
  };

  return skillFoldersIn(root).map((folder) => {
    const fallback =
      folder.path === "" ? (repository.split("/")[1] ?? "") : path.basename(folder.path);

    const walk: Walk = {
      files: [],
      open: new Set(),
      allowed: Math.min(maximumSkillSteps, stepsLeft),
      steps: 0,
    };

    const stopped = gather(folder, "", 0, walk);
    stepsLeft -= Math.min(walk.steps, walk.allowed);

    if (stopped !== null) {
      return {
        path: folder.path,
        name: fallback,
        description: null,
        files: [],
        size: 0,
        problem: stopped,
      };
    }

    const files = walk.files.toSorted((a, b) => (a.path < b.path ? -1 : 1));
    const entry = files.find((file) => file.path === skillEntryFile)?.from;
    const read = entry?.data ? readOnce(entry, entry.data) : null;
    const name = read && isName(read.name) ? read.name : fallback;
    const size = files.reduce((total, { from }) => total + from.size, 0);
    const unstorable = files.find((file) => !isFilePath(file.path));
    const placeholder = files.find(({ from }) => isLfsPointer(from.data));
    const twice = files.find(({ from }) => repeated.has(from));

    const problem = () => {
      if (entry && entry.size > largestTextFile) {
        return `${skillEntryFile} is over 1 MB, which is more than FleetFrog imports.`;
      }

      if (!read) {
        return `${skillEntryFile} doesn’t start with a name and description between --- lines.`;
      }

      if (!isName(name)) {
        return `Its name, ${name}, can’t be used. A name has lowercase letters, numbers and single hyphens.`;
      }

      if (size > maximumSkillBytes) {
        return "It’s over 16 MiB, the most a skill can hold.";
      }

      if (twice) {
        return `The repository has two files at ${twice.from.path}, so FleetFrog can’t tell which to copy.`;
      }

      if (unstorable) {
        return `FleetFrog can’t store a file at ${unstorable.path}.`;
      }

      if (!fitInOneFolder(files)) {
        return "Two of its files have the same path, or a file and a folder do. Upper and lower case count as the same.";
      }

      return placeholder
        ? `${placeholder.path} is stored with Git LFS, which FleetFrog can’t read.`
        : null;
    };

    return {
      path: folder.path,
      name,
      description: read?.description ?? null,
      files,
      size,
      problem: problem(),
    };
  });
}
