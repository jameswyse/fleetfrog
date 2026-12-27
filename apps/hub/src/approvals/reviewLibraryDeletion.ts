import { Effect, Schema, Struct } from "effect";
import { SqlClient } from "effect/sql";

import { ApprovalFindings, AskingReason } from "@fleetfrog/protocol/dashboard/approvals";
import { ActionChanged, InvalidAction } from "@fleetfrog/protocol/dashboard/clientActions";
import { CurrentCaller, Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { LibraryTarget } from "@fleetfrog/protocol/library/libraryItem";

import { revisionOf } from "../client/settingActions.ts";
import { isArchived } from "../library/archivedItems.ts";
import { libraryEditor } from "../library/libraryAccess.ts";
import { recordsAbout } from "../projects/projectRecords.ts";
import { askForApproval, lockRequests } from "./approvalRequests.ts";
import { showUnseen } from "./untrustedText.ts";

import type { UserId } from "@fleetfrog/protocol/domain/user";

export const LibraryDeletion = Schema.Struct({
  item: LibraryTarget.fields.item,
  reason: Schema.optionalKey(AskingReason),
});

function describeInput() {
  const { schema, definitions } = Schema.toJsonSchemaDocument(LibraryDeletion);

  return {
    ...schema,
    description: "Ask your person to approve permanently deleting an active Library item.",
    additionalProperties: false,
    ...(Object.keys(definitions).length && { $defs: definitions }),
  };
}

const isItem = Schema.is(LibraryTarget.fields.item);

const { versions, records } = ApprovalFindings.cases.DeleteLibraryItem.fields;

const decodeItems = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      title: Schema.String,
      uploading: Schema.Boolean,
      versions: Schema.Array(versions.value.mapFields(Struct.omit(["isNew"]))),
      records,
    }),
  ),
);

export const findLibraryItem = Effect.fnUntraced(function* (owner: UserId, item: string) {
  const sql = yield* SqlClient.SqlClient;
  const about = sql`s.item_id=i.id`;

  const [found] = yield* sql`select i.title,
      exists(select 1 from library_versions v where v.item_id=i.id and v.number is null
        and v.expires_at>clock_timestamp()) as uploading,
      (select json_agg(json_build_object('version',v.number,'kind',v.kind,'file',lead.path,
          'files',t.files,'size',t.size,'trashed',v.trashed_at is not null) order by v.number desc)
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
    where i.owner=${owner} and i.id=${item} and i.last_version>0 and i.trashed_at is null
      and not ${isArchived(sql)}`.pipe(Effect.flatMap(decodeItems));

  if (!found) {
    return {
      title: undefined,
      machine: undefined,
      facts: null,
      problem: "This item isn't in the Library any more, or has been archived.",
      describe: () => null,
    };
  }

  const describe = (seen: ReadonlySet<string>): ApprovalFindings => ({
    _tag: "DeleteLibraryItem",
    item,
    versions: found.versions.map((version) => ({
      ...version,
      file: showUnseen(version.file),
      isNew: !version.trashed && !seen.has(String(version.version)),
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

export const readDeletableItem = Effect.fnUntraced(function* (item: string) {
  const { owner } = yield* libraryEditor;

  const { title, facts } = isItem(item)
    ? yield* findLibraryItem(owner, item)
    : { title: undefined, facts: null };

  if (title === undefined) {
    return yield* new InvalidAction({ reason: "Choose an item ID from library-search." });
  }

  const current = {
    item,
    title,
    versions: facts.versions
      .filter(({ trashed }) => !trashed)
      .map(({ version, kind, file, files, size }) => ({ version, kind, file, files, size })),
  };

  return {
    current,
    revision: revisionOf("DeleteLibraryItem", current),
    inputs: { DeleteLibraryItem: describeInput() },
    help: "Give item to ask for permanent deletion of every version. Your person approves it on a page, and it can't be undone. To put an item aside instead, use library-archive. Give a short reason for them to read, without secrets.",
  };
});

export const askToDelete = Effect.fnUntraced(function* (
  input: typeof LibraryDeletion.Type,
  revision: string,
) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const caller = yield* CurrentCaller;

      if (caller._tag !== "Grant") {
        return yield* new Denied();
      }

      yield* lockRequests(caller.owner);
      const page = yield* readDeletableItem(input.item);

      if (page.revision !== revision) {
        return yield* new ActionChanged();
      }

      return yield* askForApproval(caller, {
        action: "DeleteLibraryItem",
        target: input.item,
        name: page.current.title,
        input,
        revision,
        seen: page.current.versions.map(({ version }) => String(version)),
      });
    }),
  );
}, Effect.uninterruptible);
