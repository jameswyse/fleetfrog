import { Effect, Semaphore } from "effect";
import { SqlClient } from "effect/sql";

import {
  largestTextFile,
  maximumSkillBytes,
  skillEntryFile,
} from "@fleetfrog/protocol/skills/skillSet";

import { skillsPublisher } from "../skillAccess.ts";
import { buildItem, refuse } from "../skillItem.ts";
import { checkSetSize, draftedItems } from "../skillSets.ts";
import {
  keepContents,
  keepSource,
  lockSkills,
  readContents,
  readDraft,
  readPublished,
  saveDraft,
} from "../skillStorage.ts";
import { openRepository, type Importer } from "./githubArchive.ts";
import { keptToFind, skillsInArchive } from "./skillsInArchive.ts";
import { saveCheck } from "./sourceChecks.ts";

import type { FindRepositorySkills, ImportSkills } from "@fleetfrog/protocol/skills/skillImport";
import type { SkillFile, SkillItem } from "@fleetfrog/protocol/skills/skillSet";

import type { ArchiveFile, ArchiveSkill } from "./skillsInArchive.ts";

export const oneAtATime = Semaphore.withPermit(Semaphore.makeUnsafe(1));

type Repository = Effect.Success<ReturnType<typeof openRepository>>;

export const readSkills = Effect.fnUntraced(function* (
  { repository, read }: Repository,
  commit: string,
  needed: (skill: ArchiveSkill) => readonly ArchiveFile[],
) {
  const listed = yield* read(commit, keptToFind);
  const found = skillsInArchive(repository, listed);

  const lacking = new Set(
    found.flatMap((skill) =>
      needed(skill).flatMap(({ from }) => (from.data === null ? [from.path] : [])),
    ),
  );

  if (lacking.size === 0) {
    return found;
  }

  const fetched = new Map(
    (yield* read(commit, (file) => lacking.has(file))).flatMap((entry) =>
      entry.data ? [[entry.path, entry]] : [],
    ),
  );

  return skillsInArchive(
    repository,
    listed.map((entry) => fetched.get(entry.path) ?? entry),
  );
});

const entryFile = ({ files }: ArchiveSkill) =>
  files.filter(({ path, from }) => path === skillEntryFile && from.size <= largestTextFile);

export const findRepositorySkills = Effect.fn("Skills.findInRepository")(function* ({
  repository: asked,
  ref: askedRef,
}: FindRepositorySkills) {
  const opened = yield* openRepository(yield* skillsPublisher, asked);
  const ref = askedRef ?? opened.defaultBranch;
  const commit = yield* opened.commitOf(ref);
  const found = yield* readSkills(opened, commit, entryFile);

  return {
    repository: opened.repository,
    ref,
    commit,
    skills: found.map(({ files, ...skill }) => ({ ...skill, files: files.length })),
  };
}, oneAtATime);

export const where = (repository: string, folder: string) =>
  folder === "" ? `the top of ${repository}` : `${folder} in ${repository}`;

const chosenSkills = Effect.fnUntraced(function* (
  importer: Importer,
  { repository: asked, commit, paths }: ImportSkills,
) {
  const opened = yield* openRepository(importer, asked);
  const { repository } = opened;

  const skills = (yield* readSkills(opened, commit, (skill) =>
    paths.includes(skill.path) && skill.size <= maximumSkillBytes ? skill.files : [],
  )).filter(({ path }) => paths.includes(path));

  for (const folder of paths) {
    const skill = skills.find(({ path }) => path === folder);

    if (!skill) {
      return yield* refuse(`There’s no skill at ${where(repository, folder)}.`);
    }

    if (skill.problem !== null) {
      return yield* refuse(`${skill.name} can’t be imported. ${skill.problem}`);
    }

    if (skills.some((other) => other !== skill && other.name === skill.name)) {
      return yield* refuse(
        `Two of the chosen skills are called ${skill.name}. Import one of them.`,
      );
    }
  }

  return { repository, skills };
});

export const importSkills = Effect.fn("Skills.import")(function* (input: ImportSkills) {
  const sql = yield* SqlClient.SqlClient;
  const importer = yield* skillsPublisher;
  const { owner } = importer;
  const { repository, skills } = yield* chosenSkills(importer, input);

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* lockSkills(owner);

      const published = (yield* readPublished(owner))?.items ?? [];
      const draft = yield* readDraft(owner);
      const imported: SkillItem[] = [];

      yield* checkSetSize([
        ...draftedItems(published, draft),
        ...skills.map(({ files }) => ({ files: files.map(({ from }) => from) })),
      ]);

      for (const { name, path, files: found } of skills) {
        const change = draft.find((each) => each.name === name);

        if (change?.item === null) {
          return yield* refuse(
            `${name} is removed in the draft. Publish that change, then import this one.`,
          );
        }

        if (change || published.some((item) => item.name === name)) {
          return yield* refuse(
            `The set already has a skill called ${name}. To replace it, remove it and publish, then import this one.`,
          );
        }

        const files: SkillFile[] = [];

        for (const { path: at, from } of found) {
          if (from.data === null) {
            return yield* refuse(
              `GitHub’s copy of ${repository} couldn’t be read. Try again later.`,
            );
          }

          files.push({
            path: at,
            ...(yield* keepContents(owner, from.data)),
            executable: from.executable,
          });
        }

        const source = { repository, path, ref: input.ref, commit: input.commit };

        const item = yield* buildItem({ name, source, files }, ({ checksum }) =>
          readContents(owner, checksum),
        ).pipe(
          Effect.catchTag("InvalidAction", ({ reason }) =>
            refuse(`${name} can’t be imported. ${reason}`),
          ),
        );

        yield* keepSource(owner, { ...item, source });
        yield* saveCheck(owner, source, { commit: source.commit });
        yield* saveDraft(owner, { name: item.name, item, editedBy: null });
        imported.push(item);
      }

      return { imported: imported.map(({ name }) => name) };
    }),
  );
}, oneAtATime);
