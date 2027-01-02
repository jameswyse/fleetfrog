import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { hasSameFiles } from "@fleetfrog/protocol/skills/skillUpdate";

import { draftedItems } from "../skillSets.ts";
import { readDraft, readPublished, readSource } from "../skillStorage.ts";

import type { UserId } from "@fleetfrog/protocol/domain/user";
import type { SkillItem, SkillSource } from "@fleetfrog/protocol/skills/skillSet";
import type { SkillSourceCheck } from "@fleetfrog/protocol/skills/skillUpdate";

export type ImportedItem = SkillItem & { readonly source: SkillSource };

type Place = Pick<SkillSource, "repository" | "path" | "ref">;

const decodeChecks = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      repository: Schema.String,
      path: Schema.String,
      ref: Schema.String,
      commit: Schema.NullOr(Schema.String),
      failure: Schema.NullOr(Schema.String),
      checkedAt: Schema.DateTimeUtcFromDate,
    }),
  ),
);

const longestFailure = 1_000;

export const isAt = (one: Place, other: Place) =>
  one.repository === other.repository && one.path === other.path && one.ref === other.ref;

const imported = (items: ReadonlyArray<SkillItem | null>) =>
  items.flatMap((item) => (item?.source ? [{ ...item, source: item.source }] : []));

export const importedItems = Effect.fnUntraced(function* (owner: UserId) {
  const published = (yield* readPublished(owner))?.items ?? [];

  return imported(draftedItems(published, yield* readDraft(owner)));
});

export const trackedItems = Effect.fnUntraced(function* (owner: UserId) {
  const published = (yield* readPublished(owner))?.items ?? [];
  const drafted = (yield* readDraft(owner)).map(({ item }) => item);

  return imported([...published, ...drafted]);
});

export const readChecks = Effect.fnUntraced(function* (owner: UserId) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`select repository,path,ref,commit_id as commit,failure,checked_at as "checkedAt"
    from skill_source_checks where owner=${owner}`.pipe(Effect.flatMap(decodeChecks));
});

export const saveCheck = Effect.fnUntraced(function* (
  owner: UserId,
  { repository, path, ref }: Place,
  found: { readonly commit: string } | { readonly failure: string },
) {
  const sql = yield* SqlClient.SqlClient;

  const failure =
    "failure" in found ? found.failure.replaceAll("\u0000", "").slice(0, longestFailure) : null;

  yield* "commit" in found
    ? sql`insert into skill_source_checks(owner,repository,path,ref,commit_id)
        values (${owner},${repository},${path},${ref},${found.commit})
        on conflict (owner,repository,path,ref) do update
          set commit_id=excluded.commit_id,failure=null,checked_at=now()`
    : sql`insert into skill_source_checks(owner,repository,path,ref,failure)
        values (${owner},${repository},${path},${ref},${failure})
        on conflict (owner,repository,path,ref) do update
          set failure=excluded.failure,checked_at=now()`;
});

export const dropChecksExcept = Effect.fnUntraced(function* (
  owner: UserId,
  kept: readonly ImportedItem[],
) {
  const sql = yield* SqlClient.SqlClient;

  const dropped = yield* sql`delete from skill_source_checks c where c.owner=${owner}
    and not exists (select 1
      from jsonb_to_recordset(${JSON.stringify(kept.map(({ source }) => source))}::jsonb)
        as used(repository text,path text,ref text)
      where used.repository=c.repository and used.path=c.path and used.ref=c.ref)
    returning c.path`;

  return dropped.length;
});

const missingBase =
  "FleetFrog doesn’t have the copy it imported, so it can’t compare this skill with its repository.";

export const readUpdate = Effect.fnUntraced(function* (
  owner: UserId,
  item: ImportedItem,
  checks?: Effect.Success<ReturnType<typeof readChecks>>,
) {
  const check = (checks ?? (yield* readChecks(owner))).find((each) => isAt(each, item.source));
  const base = yield* readSource(owner, item.source);

  const update =
    check?.commit && check.commit !== item.source.commit
      ? yield* readSource(owner, { ...item.source, commit: check.commit })
      : null;

  return { check, base, update: base && update && !hasSameFiles(base, update) ? update : null };
});

export const readSkillSources = Effect.fnUntraced(function* (owner: UserId) {
  const sources: SkillSourceCheck[] = [];
  const checks = yield* readChecks(owner);

  for (const item of yield* importedItems(owner)) {
    const { check, base, update } = yield* readUpdate(owner, item, checks);

    sources.push({
      name: item.name,
      source: item.source,
      checkedAt: check?.checkedAt ?? null,
      failure: base ? (check?.failure ?? null) : missingBase,
      update: update?.source?.commit ?? null,
    });
  }

  return { sources };
});
