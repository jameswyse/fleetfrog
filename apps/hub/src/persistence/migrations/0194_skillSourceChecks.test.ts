import { randomUUID } from "node:crypto";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { SkillItem } from "@fleetfrog/protocol/skills/skillSet";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { readSkillSources, saveCheck } from "../../skills/import/sourceChecks.ts";
import { keepSource } from "../../skills/skillStorage.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const newer = "2".repeat(40);

const source = {
  repository: "orchard/tools",
  path: "skills/prune",
  ref: "main",
  commit: "1".repeat(40),
};

const itemOf = (checksum: string, from: typeof source) =>
  Schema.decodeSync(Schema.toType(SkillItem))({
    name: "prune",
    description: "How to prune.",
    source: from,
    files: [{ path: "SKILL.md", checksum, size: 4, executable: false }],
    checksum: checksum.replace("a", "c"),
  });

const imported = itemOf("a".repeat(64), source);
const edited = itemOf("ab".repeat(32), source);
const encode = Schema.encodeSync(Schema.fromJsonString(Schema.toCodecJson(SkillItem)));

const upgrade = upgradedTestDatabase(
  "0194_skillSourceChecks",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;

    for (const { files } of [imported, edited]) {
      yield* sql`insert into skill_contents(owner,checksum,data,published)
        values (${owner},${files[0].checksum},${new Uint8Array(4)},${files === edited.files})`;
    }

    yield* sql`insert into skill_sources(owner,repository,path,ref,commit_id,item_json,published)
      values (${owner},${source.repository},${source.path},${source.ref},${source.commit},
        ${encode(imported)},true)`;
    yield* sql`insert into skill_versions(owner,number,checksum,items_json,changed_json)
      values (${owner},1,${"d".repeat(64)},${`[${encode(edited)}]`},'["prune"]')`;
  }),
);

test(
  "a skill imported and edited before the upgrade is listed unchecked, then offered a newer copy",
  liveEffect(() =>
    Effect.gen(function* () {
      assert.deepEqual(yield* readSkillSources(owner), {
        sources: [{ name: "prune", source, checkedAt: null, failure: null, update: null }],
      });

      const copy = itemOf("b".repeat(64), { ...source, commit: newer });
      yield* keepSource(owner, { ...copy, source: { ...source, commit: newer } });
      yield* saveCheck(owner, source, { commit: newer });

      assert.match(yield* readSkillSources(owner), {
        sources: [{ name: "prune", source, failure: null, update: newer }],
      });
    }).pipe(Effect.provide(upgrade)),
  ),
);
