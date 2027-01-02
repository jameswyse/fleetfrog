import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import { maximumSkillBytes } from "@fleetfrog/protocol/skills/skillSet";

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
import { isInFolders, keptToFind, skillsInArchive } from "./skillsInArchive.ts";

import type { FindRepositorySkills, ImportSkills } from "@fleetfrog/protocol/skills/skillImport";
import type { SkillFile, SkillItem } from "@fleetfrog/protocol/skills/skillSet";

import type { ArchiveSkill } from "./skillsInArchive.ts";

const giveUpAfter2Minutes = Effect.timeoutOrElse({
  duration: "2 minutes",
  orElse: () => refuse("GitHub took too long to send the repository. Try again later."),
});

export const findRepositorySkills = Effect.fn("Skills.findInRepository")(function* ({
  repository: asked,
  ref: askedRef,
}: FindRepositorySkills) {
  const importer = yield* skillsPublisher;
  const { repository, defaultBranch, commitOf, read } = yield* openRepository(importer, asked);
  const ref = askedRef ?? defaultBranch;
  const commit = yield* commitOf(ref);
  const found = skillsInArchive(repository, yield* read(commit, keptToFind));

  return {
    repository,
    ref,
    commit,
    skills: found.map(({ files, ...skill }) => ({ ...skill, files: files.length })),
  };
}, giveUpAfter2Minutes);

const where = (repository: string, folder: string) =>
  folder === "" ? `the top of ${repository}` : `${folder} in ${repository}`;

const chosenSkills = Effect.fnUntraced(function* (
  importer: Importer,
  { repository: asked, commit, paths }: ImportSkills,
) {
  const { repository, read } = yield* openRepository(importer, asked);
  const inFolders = yield* read(commit, isInFolders(paths));

  const chosen = (skills: readonly ArchiveSkill[]) =>
    skills.filter(({ path }) => paths.includes(path));

  const linked = new Set(
    chosen(skillsInArchive(repository, inFolders)).flatMap(({ files }) =>
      files.flatMap(({ from }) =>
        from.data === null && from.size <= maximumSkillBytes ? [from.path] : [],
      ),
    ),
  );

  const elsewhere = linked.size === 0 ? [] : yield* read(commit, (file) => linked.has(file));

  const fetched = new Map(elsewhere.flatMap((entry) => (entry.data ? [[entry.path, entry]] : [])));

  const skills = chosen(
    skillsInArchive(
      repository,
      inFolders.map((entry) => fetched.get(entry.path) ?? entry),
    ),
  );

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
}, giveUpAfter2Minutes);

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
        );

        yield* keepSource(owner, { ...item, source });
        yield* saveDraft(owner, { name: item.name, item, editedBy: null });
        imported.push(item);
      }

      yield* checkSetSize(
        draftedItems(published, [...draft, ...imported.map((item) => ({ name: item.name, item }))]),
      );

      return { imported: imported.map(({ name }) => name) };
    }),
  );
});
