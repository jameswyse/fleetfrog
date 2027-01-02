import { randomUUID } from "node:crypto";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { SkillItem } from "@fleetfrog/protocol/skills/skillSet";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import {
  dropReplacedContents,
  keepSource,
  readContents,
  readDraft,
  readPublished,
  saveVersion,
} from "../../skills/skillStorage.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());

const source = {
  repository: "orchard/tools",
  path: "skills/prune",
  ref: "main",
  commit: "1".repeat(40),
};

const itemOf = (name: string, checksum: string, from: typeof source | null) =>
  Schema.decodeSync(Schema.toType(SkillItem))({
    name,
    description: `How to ${name}.`,
    source: from,
    files: [{ path: "SKILL.md", checksum, size: 4, executable: false }],
    checksum: checksum.replace("a", "c"),
  });

const published = itemOf("graft", "a".repeat(64), null);
const drafted = itemOf("prune", "ab".repeat(32), null);
const imported = itemOf("prune", "b".repeat(64), source);
const encode = Schema.encodeSync(Schema.fromJsonString(Schema.toCodecJson(SkillItem)));

const upgrade = upgradedTestDatabase(
  "0193_skillSources",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;

    for (const { files } of [published, drafted, imported]) {
      yield* sql`insert into skill_contents(owner,checksum,data,published)
        values (${owner},${files[0].checksum},${new Uint8Array(4)},${files === published.files})`;
    }

    yield* sql`insert into skill_versions(owner,number,checksum,items_json,changed_json)
      values (${owner},1,${"d".repeat(64)},${`[${encode(published)}]`},'["graft"]')`;
    yield* sql`insert into skill_drafts(owner,name,item_json)
      values (${owner},'prune',${encode(drafted)})`;
  }),
);

test(
  "skills saved before the upgrade keep their files, and an import's files outlast its edits",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const has = (item: SkillItem) =>
        Effect.map(Effect.exit(readContents(owner, item.files[0].checksum)), ({ _tag }) => _tag);

      yield* dropReplacedContents(owner, null);
      assert.match(yield* readPublished(owner), { items: [{ name: "graft", source: null }] });
      assert.match(yield* readDraft(owner), [{ name: "prune", item: { source: null } }]);
      assert.deepEqual(yield* Effect.all([has(published), has(drafted), has(imported)]), [
        "Success",
        "Success",
        "Success",
      ]);

      yield* keepSource(owner, { ...imported, source });
      yield* sql`update skill_drafts set item_json=${encode({ ...imported, files: drafted.files })}
        where owner=${owner}`;
      yield* dropReplacedContents(owner, imported);
      assert.equal(yield* has(imported), "Success");

      yield* saveVersion(owner, {
        number: 2,
        checksum: "e".repeat(64),
        items: [published, { ...imported, files: drafted.files }],
        changed: ["prune"],
        restoredFrom: null,
        requestedBy: null,
      });
      yield* sql`delete from skill_drafts where owner=${owner}`;
      yield* dropReplacedContents(owner, imported);
      assert.equal(yield* has(imported), "Success");
    }).pipe(Effect.provide(upgrade)),
  ),
);
