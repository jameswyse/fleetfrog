import { Effect, Schema, Struct } from "effect";
import { SqlClient } from "effect/sql";

import { ApprovalFindings } from "@fleetfrog/protocol/dashboard/approvals";
import { InvalidAction } from "@fleetfrog/protocol/dashboard/clientActions";
import { LibraryTarget } from "@fleetfrog/protocol/library/libraryItem";

import { isoTime } from "../history/sessionHeader.ts";
import { isArchived } from "../library/archivedItems.ts";
import { recordsAbout } from "../projects/projectRecords.ts";
import { showUnseen } from "./untrustedText.ts";

import type { UserId } from "@fleetfrog/protocol/domain/user";

const isItem = Schema.is(LibraryTarget.fields.item);

const { versions, records } = ApprovalFindings.cases.DeleteLibraryItem.fields;

const decodeItems = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      title: Schema.String,
      trashedAt: Schema.NullOr(Schema.String),
      uploading: Schema.Boolean,
      versions: Schema.Array(
        Schema.Struct({
          ...Struct.omit(versions.value.fields, ["isNew", "trashed"]),
          trashedAt: Schema.NullOr(Schema.String),
        }),
      ),
      records,
    }),
  ),
);

export const findLibraryItem = Effect.fnUntraced(function* (
  owner: UserId,
  item: string,
  scope: "item" | "version" | { readonly trashedAt?: string },
) {
  const sql = yield* SqlClient.SqlClient;
  const about = sql`s.item_id=i.id`;

  const [found] = yield* sql`select i.title,${isoTime(sql, sql`i.trashed_at`)} as "trashedAt",
      exists(select 1 from library_versions v where v.item_id=i.id and v.number is null
        and v.expires_at>clock_timestamp()) as uploading,
      (select json_agg(json_build_object('version',v.number,'kind',v.kind,'file',lead.path,
          'files',t.files,'size',t.size,'trashedAt',${isoTime(sql, sql`v.trashed_at`)}) order by v.number desc)
        from library_versions v
        join library_files lead on lead.save_id=v.save_id and lead.position=v.lead
        cross join lateral (select count(*)::integer as files,sum(f.size)::float8 as size
          from library_files f where f.save_id=v.save_id) t
        where v.item_id=i.id and v.number is not null) as versions,
      (select coalesce(json_agg(json_build_object('kind',a.kind,'title',a.title) order by a.sequence desc),'[]')
        from (select 'result' as kind,title,sequence from (${recordsAbout(sql, "result", "all", about, { earlier: true })}) results
          union all
          select 'decision',title,sequence from (${recordsAbout(sql, "decision", "all", about, { earlier: true })}) decisions
        ) a) as records
    from library_items i
    where i.owner=${owner} and i.id=${item} and i.last_version>0
      ${scope === "version" ? sql`and i.trashed_at is null` : sql`and (i.trashed_at is not null or not ${isArchived(sql)})`}`.pipe(
    Effect.flatMap(decodeItems),
  );

  if (!found || (typeof scope === "object" && found.trashedAt !== (scope.trashedAt ?? null))) {
    return {
      title: undefined,
      machine: undefined,
      facts: null,
      problem:
        typeof scope === "object" && scope.trashedAt
          ? "This item is no longer in the Trash as requested."
          : "This item isn't in the Library any more, or has been archived.",
      describe: () => null,
    };
  }

  const describe = (seen: ReadonlySet<string>): ApprovalFindings => ({
    _tag: "DeleteLibraryItem",
    item,
    versions: found.versions.map(({ trashedAt, ...version }) => ({
      ...version,
      file: showUnseen(version.file),
      trashed: found.trashedAt !== null || trashedAt !== null,
      isNew: !found.trashedAt && !trashedAt && !seen.has(String(version.version)),
    })),
    records: found.records.map(({ kind, title }) => ({ kind, title: showUnseen(title) })),
  });

  return {
    title: found.title,
    machine: undefined,
    facts: found,
    problem: found.uploading
      ? "A new version is still uploading. Wait for it to finish, then review it here."
      : null,
    describe,
  };
});

export const readDeletableItem = Effect.fnUntraced(function* (
  owner: UserId,
  item: string,
  scope: "item" | "version",
) {
  const { title, facts } = isItem(item)
    ? yield* findLibraryItem(owner, item, scope)
    : { title: undefined, facts: null };

  if (title === undefined) {
    return yield* new InvalidAction({
      reason:
        scope === "version"
          ? "Choose an item in your Library. If the whole item is in the Trash, restore it first or use library-item to delete every version."
          : "Choose an item ID from library-search or library-trashed.",
    });
  }

  const current = {
    item,
    title,
    versionCount: facts.versions.length,
    ...(facts.trashedAt && { trashedAt: facts.trashedAt }),
    ...(scope === "version" && {
      trashedVersions: facts.versions.flatMap(({ version, trashedAt }) =>
        trashedAt ? [{ version, trashedAt }] : [],
      ),
    }),
    versions: facts.versions
      .filter(({ trashedAt }) => !facts.trashedAt && !trashedAt)
      .map(({ version, kind, file, files, size }) => ({ version, kind, file, files, size })),
  };

  return current;
});

export const lastVersion =
  "This is the only version left. If the item is archived, ask the owner to restore it first. To delete the whole item, ask for approval through library-item.";

const versionFields = ApprovalFindings.cases.DeleteLibraryVersion.fields;

const decodeVersions = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      title: Schema.String,
      files: versionFields.files,
      records: Schema.Array(
        Schema.Struct({ ...versionFields.records.value.fields, recordId: Schema.String }),
      ),
      remaining: versionFields.remaining,
      save: Schema.String,
    }),
  ),
);

export const findLibraryVersion = Effect.fnUntraced(function* (
  owner: UserId,
  item: string,
  version: number,
  trashedAt: string | undefined,
  lock?: "forDecision",
) {
  const sql = yield* SqlClient.SqlClient;

  if (lock) {
    yield* sql`select 1 from library_items where owner=${owner} and id=${item} for update`;
    yield* sql`select 1 from library_versions where item_id=${item} and number=${version} for update`;
  }

  const [found] = yield* sql`select i.title,v.save_id as save,
    (select json_agg(json_build_object('path',path,'size',size) order by position)
      from library_files where save_id=v.save_id) as files,
    array(select number from library_versions where item_id=i.id and number<>${version}
      and trashed_at is null order by number desc) as remaining,
    (select coalesce(json_agg(json_build_object('kind',kind,'title',title,'recordId',record_id) order by sequence desc),'[]')
      from project_records where owner=${owner} and library_item=i.id and library_version=v.number
        and title is not null) as records
    from library_items i join library_versions v on v.item_id=i.id
    where i.owner=${owner} and i.id=${item} and v.number=${version}
      and ${isoTime(sql, sql`v.trashed_at`)} is not distinct from ${trashedAt ?? null}
      and i.trashed_at is null`.pipe(Effect.flatMap(decodeVersions));

  return {
    title: found && `${found.title} · version ${version}`,
    machine: undefined,
    facts: found,
    problem: !found
      ? "This version is no longer available."
      : found.remaining.length === 0
        ? lastVersion
        : null,
    describe: (): ApprovalFindings | null =>
      !found
        ? null
        : {
            _tag: "DeleteLibraryVersion",
            item,
            version,
            remaining: found.remaining,
            files: found.files.map(({ path, size }) => ({ path: showUnseen(path), size })),
            records: found.records.map(({ kind, title }) => ({ kind, title: showUnseen(title) })),
          },
  };
});
