import { randomUUID } from "node:crypto";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { CurrentCaller, Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { LibraryComment, type CommentOnLibrary } from "@fleetfrog/protocol/library/libraryComments";
import { LibraryItemMissing, LibraryVersionMissing } from "@fleetfrog/protocol/library/libraryItem";

import { askForApproval, lockRequests } from "../approvals/approvalRequests.ts";
import { revisionOf } from "../client/settingActions.ts";
import { receiptSource } from "../history/receiptSources.ts";
import { reportedOrigin } from "../history/reportedOrigin.ts";
import { writtenCommentKey } from "../history/saveWriters.ts";
import { isoTime } from "../history/sessionHeader.ts";
import { transaction } from "../persistence/transaction.ts";
import { libraryEditor, libraryReader } from "./libraryAccess.ts";
import { describeAuthor } from "./libraryAuthors.ts";
import { lockLibrary } from "./libraryTree.ts";
import { hasVersions, openLibrary, visibleComments } from "./openLibrary.ts";

const decodeComments = Schema.decodeUnknownEffect(Schema.Array(LibraryComment));

const decodeTarget = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      title: Schema.String,
      version: Schema.NullOr(Schema.Int),
    }),
  ),
);

const decodeWriter = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      writer: Schema.NullOr(Schema.String),
      text: Schema.String,
    }),
  ),
);

export const readComments = Effect.fn("Library.comments")(function* ({
  id,
}: {
  readonly id: string;
}) {
  const caller = yield* CurrentCaller;
  const reader = yield* libraryReader;
  const sql = yield* SqlClient.SqlClient;

  const sources = yield* receiptSource(caller, {
    owner: sql`i.owner`,
    key: sql`'comment:'||i.id||':'||c.id`,
    library: { tool: "comment" },
    written: writtenCommentKey(sql, sql`c.id`),
    at: sql`c.written_at`,
  });

  const author = describeAuthor(sql, caller, sources, sql`c.written_by`, reader.projects);
  const owner = caller._tag === "Owner";
  const editor = owner || (caller.access === "edit" && reader.projects === "all");
  const mine = sql`c.written_by is not distinct from ${owner ? null : caller.id}::text`;

  const rows = yield* sql`with ${openLibrary(sql, reader)}
    select c.id,c.version,c.text,${author} as by,
      ${isoTime(sql, sql`c.written_at`)} as at,${isoTime(sql, sql`c.edited_at`)} as "editedAt",
      ${isoTime(sql, sql`c.resolved_at`)} as "resolvedAt",
      ${editor} and ${mine} as "canEdit",${editor}::boolean as "canResolve",
      ${editor} and (${owner} or ${mine}) as "canDelete"
    from items i left join ${visibleComments(sql, reader)} c on c.item_id=i.id
    where i.id=${id} and not i.in_trash order by c.written_at,c.id`;

  if (!rows.length) {
    return yield* new LibraryItemMissing();
  }

  return yield* decodeComments(rows.filter((row) => row.id !== null));
}, transaction);

export const commentOnLibrary = Effect.fn("Library.comment")(function* (
  input: CommentOnLibrary,
  { newId }: { readonly newId?: string } = {},
) {
  const caller = yield* libraryEditor;
  const { owner } = caller;
  const sql = yield* SqlClient.SqlClient;
  const { id, action } = input;
  const writer = caller._tag === "Grant" ? caller.id : null;

  if (action === "delete" && writer !== null) {
    yield* lockRequests(owner);
  }

  yield* lockLibrary(owner);

  const requested = action === "add" ? input.version : undefined;

  const [item] = yield* sql`with ${openLibrary(sql, { owner, projects: "all" })}
    select i.title,(select max(v.number) from library_versions v
      where v.item_id=i.id and v.trashed_at is null and not v.released
      and ${requested === undefined ? hasVersions(sql) : sql`v.number=${requested}`}) as version
    from items i where i.id=${id} and not i.in_trash`.pipe(Effect.flatMap(decodeTarget));

  if (!item) {
    return yield* new LibraryItemMissing();
  }

  const comment = action === "add" ? (newId ?? randomUUID()) : input.comment;
  const receipt = { status: "CommentedInLibrary", item: id, comment, action } as const;

  if (action === "add") {
    if (requested !== undefined && item.version === null) {
      return yield* new LibraryVersionMissing();
    }

    yield* sql`insert into library_comments(id,item_id,version,text,written_by,reported_origin,client_label)
      values (${comment},${id},${item.version},${input.text},${writer},${reportedOrigin(caller, input)}::jsonb,(select label from project_grants where id=${writer} and owner=${owner}))`;

    return receipt;
  }

  const target = sql`where id=${comment} and item_id=${id}`;

  const [found] = yield* sql`select written_by as writer,text from library_comments ${target}`.pipe(
    Effect.flatMap(decodeWriter),
  );

  if (!found) {
    return yield* new LibraryItemMissing();
  }

  if (action === "edit") {
    if (found.writer !== writer) {
      return yield* new Denied();
    }

    yield* sql`update library_comments set text=${input.text},edited_at=clock_timestamp() ${target}`;
  } else if (action === "delete") {
    if (caller._tag === "Grant" && found.writer !== writer) {
      return yield* askForApproval(caller, {
        action: "DeleteLibraryComment",
        name: item.title,
        target: comment,
        input: { item: id, comment },
        revision: revisionOf("DeleteLibraryComment", found),
        seen: [],
      });
    }

    yield* sql`delete from library_comments ${target}`;
  } else {
    yield* sql`update library_comments set resolved_at=${action === "resolve" ? sql`coalesce(resolved_at,clock_timestamp())` : sql`null`} ${target}`;
  }

  return receipt;
}, transaction);
