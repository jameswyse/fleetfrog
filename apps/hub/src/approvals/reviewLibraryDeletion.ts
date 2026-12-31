import { Effect, Schema, Struct } from "effect";
import { SqlClient } from "effect/sql";

import { ApprovalFindings } from "@fleetfrog/protocol/dashboard/approvals";
import { InvalidAction } from "@fleetfrog/protocol/dashboard/clientActions";
import { LibraryTarget } from "@fleetfrog/protocol/library/libraryItem";

import { isoTime } from "../history/sessionHeader.ts";
import { lockLibrary } from "../library/libraryTree.ts";
import { filesIn, hasVersions, openLibrary, totalsOf } from "../library/openLibrary.ts";
import { showUnseen } from "./untrustedText.ts";

import type { UserId } from "@fleetfrog/protocol/domain/user";

const everyProject = { projects: "all" } as const;

const isItem = Schema.is(LibraryTarget.fields.item);

const { versions } = ApprovalFindings.cases.DeleteLibraryItem.fields;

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
    }),
  ),
);

export const findLibraryItem = Effect.fnUntraced(function* (
  owner: UserId,
  item: string,
  scope: "item" | "version" | { readonly trashedAt?: string },
) {
  const sql = yield* SqlClient.SqlClient;

  const [found] = yield* sql`with ${openLibrary(sql, { owner, ...everyProject })}
    select i.title,${isoTime(sql, sql`i.trashed_at`)} as "trashedAt",
      exists(select 1 from library_uploads u where u.item_id=i.id
        and u.expires_at>clock_timestamp()) as uploading,
      (select coalesce(json_agg(json_build_object('version',v.number,'kind',v.kind,'file',lead.path,
          'files',t.files,'size',t.size,'trashedAt',${isoTime(sql, sql`v.trashed_at`)}) order by v.number desc),'[]')
        from library_versions v ${totalsOf(sql, everyProject, sql`v.id`)}
        cross join lateral (select f.path from ${filesIn(sql, everyProject, sql`v.id`)} f
          order by f.position<>coalesce(v.lead,0),f.position limit 1) lead
        where v.item_id=i.id and not v.released) as versions
    from items i
    where i.id=${item} and ${hasVersions(sql)} and not i.released
      ${scope === "version" ? sql`and not i.in_trash` : sql`and (i.trashed_at is not null or (not i.in_trash and not i.in_archive))`}`.pipe(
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
          : "Choose an item ID from library-search. For the Trash, set scope to trash.",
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
    yield* lockLibrary(owner);
  }

  const [found] = yield* sql`with ${openLibrary(sql, { owner, ...everyProject })}
    select i.title,v.id as save,
      (select coalesce(json_agg(json_build_object('path',f.path,'size',f.size) order by f.position),'[]')
        from ${filesIn(sql, everyProject, sql`v.id`)} f) as files,
      array(select number from library_versions where item_id=i.id and number<>${version}
        and trashed_at is null and not released order by number desc) as remaining
    from items i join library_versions v on v.item_id=i.id
    where i.id=${item} and v.number=${version} and ${hasVersions(sql)}
      and ${isoTime(sql, sql`v.trashed_at`)} is not distinct from ${trashedAt ?? null}
      and not i.in_trash and not v.released`.pipe(Effect.flatMap(decodeVersions));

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
          },
  };
});

const decodeTarget = Schema.decodeUnknownEffect(
  Schema.Struct({ item: LibraryTarget.fields.item, comment: LibraryTarget.fields.item }),
);

const decodeComments = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      title: Schema.String,
      text: Schema.String,
      version: Schema.NullOr(Schema.Int),
    }),
  ),
);

export const reviewCommentDeletion = Effect.fnUntraced(function* (
  owner: UserId,
  input: unknown,
  lock?: "forDecision",
) {
  const sql = yield* SqlClient.SqlClient;
  const { item, comment } = yield* decodeTarget(input);

  if (lock) {
    yield* lockLibrary(owner);
  }

  const [found] = yield* sql`with ${openLibrary(sql, { owner, ...everyProject })}
    select i.title,c.text,c.version from items i join library_comments c on c.item_id=i.id
    where i.id=${item} and c.id=${comment} and not i.in_trash`.pipe(Effect.flatMap(decodeComments));

  return {
    title: found?.title,
    machine: undefined,
    facts: found ?? null,
    problem: found ? null : "This comment is no longer available.",
    describe: (): ApprovalFindings | null =>
      found
        ? {
            _tag: "DeleteLibraryComment",
            item,
            version: found.version,
            text: showUnseen(found.text),
          }
        : null,
    apply: found ? sql`delete from library_comments where id=${comment} and item_id=${item}` : null,
  };
});
