import { Cause, DateTime, Effect, Schedule, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { Role, UserId } from "@fleetfrog/protocol/domain/user";
import { maximumSkillBytes } from "@fleetfrog/protocol/skills/skillSet";

import { ChangeNotices } from "../../dashboard/changeNotices.ts";
import { outliveFailures } from "../../persistence/repeatInBackground.ts";
import { skillsPublisher } from "../skillAccess.ts";
import { buildItem, refuse } from "../skillItem.ts";
import {
  dropReplacedContents,
  keepContents,
  keepSource,
  lockSkills,
  readContents,
  readSource,
} from "../skillStorage.ts";
import { openRepository } from "./githubArchive.ts";
import { oneAtATime, readSkills, where } from "./importSkills.ts";
import {
  dropChecksExcept,
  importedItems,
  isAt,
  readChecks,
  readSkillSources,
  saveCheck,
  trackedItems,
  type ImportedItem,
} from "./sourceChecks.ts";

import type { SkillFile } from "@fleetfrog/protocol/skills/skillSet";

import type { ArchiveSkill } from "./skillsInArchive.ts";

const keepCopy = Effect.fnUntraced(function* (
  owner: UserId,
  item: ImportedItem,
  commit: string,
  skills: readonly ArchiveSkill[],
) {
  const { repository, path } = item.source;
  const skill = skills.find((each) => each.path === path);

  if (!skill) {
    return yield* refuse(`There’s no longer a skill at ${where(repository, path)}.`);
  }

  if (skill.problem !== null) {
    return yield* refuse(`The newer copy can’t be used. ${skill.problem}`);
  }

  const files: SkillFile[] = [];

  for (const { path: at, from } of skill.files) {
    if (from.data === null) {
      return yield* refuse(`GitHub’s copy of ${repository} couldn’t be read. Try again later.`);
    }

    files.push({
      path: at,
      ...(yield* keepContents(owner, from.data)),
      executable: from.executable,
    });
  }

  const source = { ...item.source, commit };

  const copy = yield* buildItem({ name: item.name, source, files }, ({ checksum }) =>
    readContents(owner, checksum),
  ).pipe(
    Effect.catchTag("InvalidAction", ({ reason }) =>
      refuse(`The newer copy can’t be used. ${reason}`),
    ),
  );

  return yield* keepSource(owner, { ...copy, source });
});

const decodeRoles = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ role: Role })));

export const checkRepository = Effect.fn("Skills.checkSource")(function* (
  owner: UserId,
  repository: string,
  ref: string,
) {
  const sql = yield* SqlClient.SqlClient;

  const [importer] = yield* sql`select role from users where id=${owner}`.pipe(
    Effect.flatMap(decodeRoles),
  );

  if (!importer) {
    return;
  }

  const comesFromHere = ({ source }: ImportedItem) =>
    source.repository === repository && source.ref === ref;

  const wanted = (yield* importedItems(owner)).filter(comesFromHere);

  if (wanted.length === 0) {
    return;
  }

  const found = yield* Effect.gen(function* () {
    const opened = yield* openRepository({ owner, role: importer.role }, repository);
    const commit = yield* opened.commitOf(ref);
    const checks = yield* readChecks(owner);
    let held = true;

    for (const { source } of wanted) {
      const check = checks.find((each) => isAt(each, source));

      held &&=
        check?.commit === commit &&
        check.failure === null &&
        (yield* readSource(owner, { ...source, commit })) !== null;
    }

    if (held) {
      return { commit, skills: null };
    }

    const paths = wanted.map(({ source }) => source.path);

    const skills = yield* readSkills(opened, commit, (skill) =>
      paths.includes(skill.path) && skill.size <= maximumSkillBytes ? skill.files : [],
    );

    return { commit, skills };
  }).pipe(Effect.catchTag("InvalidAction", ({ reason }) => Effect.succeed({ failure: reason })));

  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* lockSkills(owner);
      const still = yield* importedItems(owner);

      for (const item of wanted) {
        if (!still.some(({ source }) => isAt(source, item.source))) {
          continue;
        }

        if ("failure" in found || found.skills === null) {
          yield* saveCheck(owner, item.source, found);
          continue;
        }

        yield* saveCheck(
          owner,
          item.source,
          yield* sql.withTransaction(keepCopy(owner, item, found.commit, found.skills)).pipe(
            Effect.as({ commit: found.commit }),
            Effect.catchTag("InvalidAction", ({ reason }) => Effect.succeed({ failure: reason })),
          ),
        );
      }

      yield* dropReplacedContents(owner, null);
    }),
  );

  yield* ChangeNotices.use(({ publish }) => publish(owner, ["skills"]));
}, oneAtATime);

export const checkSkillSources = Effect.fn("Skills.checkSources")(function* () {
  const { owner } = yield* skillsPublisher;
  const places = new Map<string, ImportedItem["source"]>();

  for (const { source } of yield* importedItems(owner)) {
    places.set(JSON.stringify([source.repository, source.ref]), source);
  }

  for (const { repository, ref } of places.values()) {
    yield* checkRepository(owner, repository, ref);
  }

  return yield* readSkillSources(owner);
});

const decodeOwners = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ owner: UserId })));

const aDay = 24 * 60 * 60 * 1000;

const tidyChecks = Effect.fnUntraced(function* (owner: UserId) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* lockSkills(owner);

      if ((yield* dropChecksExcept(owner, yield* trackedItems(owner))) > 0) {
        yield* dropReplacedContents(owner, null);
      }

      return yield* importedItems(owner);
    }),
  );
});

const unfinished = "FleetFrog couldn’t finish checking this repository.";

export const checkOldestSource = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const due = DateTime.toEpochMillis(yield* DateTime.now) - aDay;

  const owners = yield* sql`select owner from skill_sources
    union select owner from skill_source_checks`.pipe(Effect.flatMap(decodeOwners));

  const waiting: Array<{
    readonly owner: UserId;
    readonly source: ImportedItem["source"];
    readonly checked: number;
  }> = [];

  for (const { owner } of owners) {
    const items = yield* tidyChecks(owner);
    const checks = yield* readChecks(owner);

    for (const { source } of items) {
      const at = checks.find((each) => isAt(each, source))?.checkedAt;

      waiting.push({ owner, source, checked: at ? DateTime.toEpochMillis(at) : 0 });
    }
  }

  const [next] = waiting
    .filter(({ checked }) => checked <= due)
    .toSorted((a, b) => a.checked - b.checked);

  if (next) {
    yield* checkRepository(next.owner, next.source.repository, next.source.ref).pipe(
      Effect.tapCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.ignore(saveCheck(next.owner, next.source, { failure: unfinished })),
      ),
    );
  }
});

export const keepSourcesChecked = outliveFailures(checkOldestSource, "Checking skill sources").pipe(
  Effect.repeat(Schedule.spaced("10 minutes")),
);
