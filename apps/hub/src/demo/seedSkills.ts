import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import { saveCheck } from "../skills/import/sourceChecks.ts";
import { sendToMachines } from "../skills/machineSkills.ts";
import { buildItem, setChecksum } from "../skills/skillItem.ts";
import {
  keepContents,
  keepSource,
  readVersions,
  saveDraft,
  saveVersion,
} from "../skills/skillStorage.ts";
import { demoClientId, demoClientName } from "./demoClient.ts";
import { demoSkillDraft, demoSkillVersions, frontendPolishUpdate } from "./demoSkills.ts";
import { DemoVisitor } from "./demoVisitor.ts";
import { uuidFrom } from "./demoWorld.ts";

import type { UserId } from "@fleetfrog/protocol/domain/user";
import type { SkillItem } from "@fleetfrog/protocol/skills/skillSet";

import type { DemoSkill } from "./demoSkills.ts";

const encoder = new TextEncoder();

const keepItem = Effect.fnUntraced(function* (owner: UserId, { name, source, files }: DemoSkill) {
  const kept = yield* Effect.forEach(files, ({ path, text, executable = false }) => {
    const data = encoder.encode(text);

    return Effect.map(keepContents(owner, data), (saved) => ({
      data,
      file: { path, executable, ...saved },
    }));
  });

  return yield* buildItem(
    { name, source: source ?? null, files: kept.map(({ file }) => file) },
    ({ checksum }) =>
      Effect.succeed(kept.find(({ file }) => file.checksum === checksum)?.data ?? new Uint8Array()),
  );
}, Effect.orDie);

const changedNames = (before: readonly SkillItem[], after: readonly SkillItem[]) =>
  [...new Set([...before, ...after].map(({ name }) => name))].filter(
    (name) =>
      before.find((item) => item.name === name)?.checksum !==
      after.find((item) => item.name === name)?.checksum,
  );

export const seedSkills = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const { userId: owner } = yield* DemoVisitor;

  if ((yield* readVersions(owner)).length > 0) {
    return;
  }

  let published: readonly SkillItem[] = [];

  for (const [index, { daysAgo, items: wanted }] of demoSkillVersions.entries()) {
    const items = yield* Effect.forEach(wanted, (item) => keepItem(owner, item));
    const number = index + 1;

    yield* Effect.forEach(items, (item) =>
      item.source ? keepSource(owner, { ...item, source: item.source }) : Effect.void,
    );

    yield* saveVersion(owner, {
      number,
      checksum: setChecksum(items),
      items,
      changed: changedNames(published, items),
      restoredFrom: null,
      requestedBy: null,
    });
    yield* sql`update skill_versions set published_at=now() - make_interval(days => ${daysAgo})
      where owner=${owner} and number=${number}`;

    published = items;
  }

  const update = yield* keepItem(owner, frontendPolishUpdate);
  yield* keepSource(owner, { ...update, source: frontendPolishUpdate.source });
  yield* saveCheck(owner, frontendPolishUpdate.source, frontendPolishUpdate.source);

  yield* Effect.forEach(demoSkillDraft, (change) =>
    Effect.flatMap(keepItem(owner, change), (item) =>
      saveDraft(owner, { name: item.name, item, editedBy: demoClientName }),
    ),
  );

  yield* sql`insert into approval_requests
    (id,owner,client,action,target,name,input_json,seen_json,asked_revision,requested_at,expires_at)
    values (${uuidFrom("demo skills approval")},${owner},${demoClientId},'PublishSkills','skills',
    ${`${demoSkillDraft.length} changes`},'{}','[]',${uuidFrom("demo skills asked")},
    now()-interval '20 minutes',now()+interval '24 hours')`;

  yield* sendToMachines(owner);
});
