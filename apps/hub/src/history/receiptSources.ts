import { Effect, Option, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { LibraryCommentReceipt } from "@fleetfrog/protocol/library/libraryComments";
import { LibraryArchiveReceipt, LibrarySaveReceipt } from "@fleetfrog/protocol/library/libraryItem";
import { RecordReceipt } from "@fleetfrog/protocol/projects";

import { readableOrigin } from "./reportedOrigin.ts";
import { historyReader, readableBy } from "./visibleHistory.ts";

import type { Statement } from "effect/sql";

import type { CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";
import type { Event, SessionId } from "@fleetfrog/protocol/domain/history";

import type { HistoryReader } from "./visibleHistory.ts";

const batchReceipt = Schema.Struct({
  save: LibrarySaveReceipt.fields.save,
  status: Schema.Literal("SavedToLibrary"),
});

const decodeReceipt = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Union([
      RecordReceipt,
      LibrarySaveReceipt,
      LibraryArchiveReceipt,
      batchReceipt,
      LibraryCommentReceipt,
    ]),
  ),
  { onExcessProperty: "error" },
);

export function receiptKeys(event: Event) {
  if (
    event.kind !== "result" ||
    !/(?:Recorded|SavingToLibrary|SavedToLibrary|ArchivedInLibrary|CommentedInLibrary)/u.test(
      event.body,
    )
  ) {
    return null;
  }

  const keys = [];

  for (const [json] of event.body.matchAll(/\{[^{}]{1,1024}\}/gu)) {
    const receipt = decodeReceipt(json.replace(/\\+(?=")/gu, ""));

    if (Option.isNone(receipt)) {
      continue;
    }

    if ("save" in receipt.value) {
      keys.push(
        "item" in receipt.value
          ? `library:${receipt.value.item}:${receipt.value.save}`
          : `library:${receipt.value.save}`,
      );
    } else if (receipt.value.status === "CommentedInLibrary" && receipt.value.action === "add") {
      keys.push(`comment:${receipt.value.item}:${receipt.value.comment}`);
    } else if (receipt.value.status === "ArchivedInLibrary") {
      keys.push(`archive:${receipt.value.item}:${receipt.value.archive}`);
    } else if (receipt.value.status === "Recorded") {
      const { projectId, commandId, recordId } = receipt.value;
      keys.push(`${projectId}:${commandId}:${recordId}`);
    }
  }

  return keys.length ? keys : null;
}

interface Receipt {
  readonly owner: Statement.Fragment;
  readonly key: Statement.Fragment;
  readonly written?: Statement.Fragment;
  readonly library?: { readonly tool: "save" | "comment"; readonly legacy?: Statement.Fragment };
  readonly at: Statement.Fragment;
}

const nearbyEvents = 4;

const nearestModel = (sql: SqlClient.SqlClient) => sql`(select m.details::json->>'model'
  from history_events m where m.owner=s.owner and m.session=s.session and m.ordinal<s.events
    and m.ordinal between saved.ordinal-${nearbyEvents} and saved.ordinal+${nearbyEvents}
    and m.kind in ('assistant','call','usage','result') and m.details::json->>'model' is not null
  order by abs(m.ordinal-saved.ordinal),m.ordinal limit 1)`;

export function readableSource(
  sql: SqlClient.SqlClient,
  reader: HistoryReader,
  receipt: Receipt,
  opened: typeof SessionId.Type | null = null,
) {
  const { owner, key, written, at, library } = receipt;
  const shown = library?.legacy ? sql`array[${key},${library.legacy}]` : sql`array[${key}]`;
  const matched = written ? sql`${shown}||array[${written}]` : shown;

  const original = library
    ? sql`and (not e.record_receipts @> array[${key}] or exists (
    select 1 from history_events k where k.owner=e.owner and k.session=e.session
      and k.kind='call' and k.ordinal<e.ordinal
      and k.details::json->>'call'=e.details::json->>'call'
      and (k.details::json->>'name' ~* ${`library[-_ ]?${library.tool}`} or k.body ~* ${`library[-_ ]?${library.tool}`})
  ))`
    : sql``;

  const visible = readableBy(sql, reader, "s");

  const preferred = sql`session is not distinct from ${opened}::uuid desc,held_before desc,
    fork_seen_at nulls first,active_at nulls first,session`;

  return sql`(select json_build_object('session',s.session,'title',s.title,'tool',s.tool,'machine',s.machine,'from',saved.ordinal,
      'numbering',s.numbering ${library ? sql`, 'model',${nearestModel(sql)}` : sql``})
    from (
      select (array_agg(session order by ${preferred}))[1] as session,
        (array_agg(ordinal order by ${preferred}))[1] as ordinal
      from (
        select *,bool_or(held_before) over (partition by conversation) as made_save
        from (
        select h.session,coalesce(h.copy_of,h.session) as conversation,h.fork_seen_at,h.active_at,
          h.fork_seen_at is null or ${at}>h.fork_seen_at as held_before,
          bool_or(e.record_receipts && ${shown}) as shown,
          coalesce(min(e.ordinal) filter (where e.record_receipts && ${shown}),max(e.ordinal)) as ordinal,
          bool_or(bool_or(e.record_receipts && ${shown})) over () as any_shown
        from history_events e cross join lateral (
          select session,copy_of,fork_seen_at,active_at from history_sessions
          where owner=e.owner and session=e.session and e.ordinal<events offset 0
        ) h
        where e.owner=${owner} and e.record_receipts is not null
          and e.record_receipts && (${matched}) ${original}
        group by h.session,h.copy_of,h.fork_seen_at,h.active_at
        ) found where shown or not any_shown
      ) holders
      where made_save
      having count(distinct conversation)=1
    ) saved join retained_history_sessions s using(session)
    where ${visible})`;
}

export const receiptSource = Effect.fnUntraced(function* (
  caller: CurrentCaller["Service"],
  receipt: Receipt,
) {
  const sql = yield* SqlClient.SqlClient;

  return yield* historyReader(caller).pipe(
    Effect.map((reader) => ({
      source: readableSource(sql, reader, receipt),
      reported: readableOrigin(sql, reader),
    })),
    Effect.catchTag("Denied", () =>
      Effect.succeed({ source: sql`null::json`, reported: readableOrigin(sql) }),
    ),
  );
});
