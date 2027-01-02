import { hash } from "node:crypto";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { WantedSkills } from "@fleetfrog/protocol/skills/installedSkills";
import {
  DraftChange,
  ItemName,
  SkillItem,
  SkillVersion,
} from "@fleetfrog/protocol/skills/skillSet";

import { JsonColumn } from "../persistence/database.ts";
import { refuse } from "./skillItem.ts";

import type { MachineId } from "@fleetfrog/protocol/domain/machine";
import type { UserId } from "@fleetfrog/protocol/domain/user";
import type { SkillSource, SkillVersionContents } from "@fleetfrog/protocol/skills/skillSet";

const ItemColumn = Schema.NullOr(JsonColumn(SkillItem));
const ItemsColumn = JsonColumn(Schema.Array(SkillItem));
const NamesColumn = JsonColumn(Schema.Array(ItemName));

const encodeItem = Schema.encodeSync(ItemColumn);
const encodeItems = Schema.encodeSync(ItemsColumn);
const encodeNames = Schema.encodeSync(NamesColumn);

const versionRow = {
  ...SkillVersion.fields,
  changed: NamesColumn,
  publishedAt: Schema.DateTimeUtcFromDate,
};

const decodeVersions = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct(versionRow)));

const decodeContents = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ ...versionRow, items: ItemsColumn })),
);

const decodeDraft = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      ...DraftChange.fields,
      item: ItemColumn,
      editedAt: Schema.DateTimeUtcFromDate,
    }),
  ),
);

const decodeData = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ data: Schema.Uint8Array })),
);

const versionColumns = (sql: SqlClient.SqlClient) =>
  sql`number,checksum,changed_json as changed,restored_from as "restoredFrom",
    requested_by as "requestedBy",published_at as "publishedAt"`;

export const lockSkills = Effect.fnUntraced(function* (owner: UserId) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`select pg_advisory_xact_lock(hashtextextended(${`skills ${owner}`},0))`;
});

export const readVersions = Effect.fnUntraced(function* (owner: UserId) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`select ${versionColumns(sql)} from skill_versions
    where owner=${owner} order by number desc`.pipe(Effect.flatMap(decodeVersions));
});

const decodeWanted = Schema.decodeUnknownEffect(Schema.Array(WantedSkills));

export const wantedOn = Effect.fnUntraced(function* (machine: MachineId) {
  const sql = yield* SqlClient.SqlClient;

  const [latest] = yield* sql`select v.number as version,v.checksum
    from skill_versions v join machines m on m.owner=v.owner
    where m.id=${machine} order by v.number desc limit 1`.pipe(Effect.flatMap(decodeWanted));

  return latest ?? null;
});

export const readPublished = Effect.fnUntraced(function* (owner: UserId, number?: number) {
  const sql = yield* SqlClient.SqlClient;

  const [found] = yield* sql`select ${versionColumns(sql)},items_json as items from skill_versions
    where owner=${owner} ${number === undefined ? sql`` : sql`and number=${number}`}
    order by number desc limit 1`.pipe(Effect.flatMap(decodeContents));

  return found ?? null;
});

export const readDraft = Effect.fnUntraced(function* (owner: UserId) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`select name,item_json as item,edited_by as "editedBy",edited_at as "editedAt"
    from skill_drafts where owner=${owner} order by name`.pipe(Effect.flatMap(decodeDraft));
});

export const readContents = Effect.fnUntraced(function* (owner: UserId, checksum: string) {
  const sql = yield* SqlClient.SqlClient;

  const [found] =
    yield* sql`select data from skill_contents where owner=${owner} and checksum=${checksum}`.pipe(
      Effect.flatMap(decodeData),
    );

  return found?.data ?? (yield* refuse("This file is no longer in FleetFrog."));
});

export const pieceBytes = 256 * 1024;

export const readPublishedPiece = Effect.fnUntraced(function* (
  owner: UserId,
  checksum: string,
  offset: number,
) {
  const sql = yield* SqlClient.SqlClient;

  const [found] =
    yield* sql`select substring(data from ${offset + 1}::int for ${pieceBytes}::int) as data
      from skill_contents where owner=${owner} and checksum=${checksum} and published`.pipe(
      Effect.flatMap(decodeData),
    );

  return found?.data ?? null;
});

export const keepContents = Effect.fnUntraced(function* (owner: UserId, data: Uint8Array) {
  const sql = yield* SqlClient.SqlClient;
  const checksum = hash("sha256", data);

  yield* sql`insert into skill_contents(owner,checksum,data)
    values (${owner},${checksum},${data}) on conflict do nothing`;

  return { checksum, size: data.byteLength };
});

const checksumsIn = (items: ReadonlyArray<SkillItem | null>) =>
  items.flatMap((item) => item?.files.map(({ checksum }) => checksum) ?? []);

const decodeSources = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ item: JsonColumn(SkillItem) })),
);

const sourcesIn = (sql: SqlClient.SqlClient, items: ReadonlyArray<SkillItem | null>) =>
  sql`jsonb_to_recordset(${JSON.stringify(items.flatMap((item) => item?.source ?? []))}::jsonb)
    as used(repository text,path text,ref text,"commit" text)
    where used.repository=s.repository and used.path=s.path and used.ref=s.ref
      and used."commit"=s.commit_id`;

const placesIn = (sql: SqlClient.SqlClient, items: ReadonlyArray<SkillItem | null>) =>
  sql`jsonb_to_recordset(${JSON.stringify(items.flatMap((item) => item?.source ?? []))}::jsonb)
    as placed(repository text,path text,ref text)
    where placed.repository=s.repository and placed.path=s.path and placed.ref=s.ref`;

export const keepSource = Effect.fnUntraced(function* (
  owner: UserId,
  item: SkillItem & { readonly source: SkillSource },
) {
  const sql = yield* SqlClient.SqlClient;
  const { repository, path, ref, commit } = item.source;

  yield* sql`insert into skill_sources(owner,repository,path,ref,commit_id,item_json)
    values (${owner},${repository},${path},${ref},${commit},${encodeItem(item)})
    on conflict do nothing`;
});

export const readSource = Effect.fnUntraced(function* (
  owner: UserId,
  { repository, path, ref, commit }: SkillSource,
) {
  const sql = yield* SqlClient.SqlClient;

  const [found] = yield* sql`select item_json as item from skill_sources
    where owner=${owner} and repository=${repository} and path=${path} and ref=${ref}
      and commit_id=${commit}`.pipe(Effect.flatMap(decodeSources));

  return found?.item ?? null;
});

export const dropReplacedContents = Effect.fnUntraced(function* (
  owner: UserId,
  before: SkillItem | null,
) {
  const sql = yield* SqlClient.SqlClient;
  const drafted = (yield* readDraft(owner)).map(({ item }) => item);

  const dropped = yield* sql`delete from skill_sources s where s.owner=${owner} and not s.published
    and not exists (select 1 from ${sourcesIn(sql, drafted)})
    and not exists (select 1 from skill_source_checks c where c.owner=s.owner
      and c.repository=s.repository and c.path=s.path and c.ref=s.ref and c.commit_id=s.commit_id
      and (exists (select 1 from skill_sources p where p.owner=s.owner and p.published
          and p.repository=s.repository and p.path=s.path and p.ref=s.ref)
        or exists (select 1 from ${placesIn(sql, drafted)})))
    returning s.item_json as item`.pipe(Effect.flatMap(decodeSources));

  const sources = yield* sql`select item_json as item from skill_sources
    where owner=${owner}`.pipe(Effect.flatMap(decodeSources));

  const kept = new Set(checksumsIn([...drafted, ...sources.map(({ item }) => item)]));

  const replaced = checksumsIn([before, ...dropped.map(({ item }) => item)]).filter(
    (checksum) => !kept.has(checksum),
  );

  yield* sql`delete from skill_contents where owner=${owner} and not published
    and checksum in (select jsonb_array_elements_text(${JSON.stringify(replaced)}::jsonb))`;
});

export const saveDraft = Effect.fnUntraced(function* (
  owner: UserId,
  { name, item, editedBy }: Pick<DraftChange, "name" | "item" | "editedBy">,
) {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`insert into skill_drafts(owner,name,item_json,edited_by)
    values (${owner},${name},${encodeItem(item)},${editedBy})
    on conflict (owner,name) do update
      set item_json=excluded.item_json,edited_by=excluded.edited_by,edited_at=now()`;
});

export const rebaseDraft = Effect.fnUntraced(function* (
  owner: UserId,
  { name, item }: Pick<DraftChange, "name" | "item">,
) {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`update skill_drafts set item_json=${encodeItem(item)}
    where owner=${owner} and name=${name}`;
});

export const discardDraft = Effect.fnUntraced(function* (
  owner: UserId,
  names: ReadonlyArray<ItemName>,
) {
  const sql = yield* SqlClient.SqlClient;

  if (names.length > 0) {
    yield* sql`delete from skill_drafts where owner=${owner} and ${sql.in("name", names)}`;
  }
});

export const saveVersion = Effect.fnUntraced(function* (
  owner: UserId,
  {
    number,
    checksum,
    items,
    changed,
    restoredFrom,
    requestedBy,
  }: Omit<SkillVersionContents, "publishedAt">,
) {
  const sql = yield* SqlClient.SqlClient;

  const [saved] = yield* sql`insert into skill_versions
      (owner,number,checksum,items_json,changed_json,restored_from,requested_by)
    values (${owner},${number},${checksum},${encodeItems(items)},${encodeNames(changed)},
      ${restoredFrom},${requestedBy})
    returning ${versionColumns(sql)}`.pipe(Effect.flatMap(decodeVersions));

  yield* sql`update skill_contents set published=true where owner=${owner} and not published
    and checksum in (select jsonb_array_elements_text(${JSON.stringify(checksumsIn(items))}::jsonb))`;
  yield* sql`update skill_sources s set published=true where s.owner=${owner} and not s.published
    and exists (select 1 from ${sourcesIn(sql, items)})`;

  return saved ?? (yield* Effect.die("The published version wasn't saved."));
});
