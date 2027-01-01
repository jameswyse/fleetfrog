import { Effect, Option, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { LibraryCommentReceipt } from "@fleetfrog/protocol/library/libraryComments";
import { LibraryArchiveReceipt, LibrarySaveReceipt } from "@fleetfrog/protocol/library/libraryItem";
import { RecordReceipt } from "@fleetfrog/protocol/projects";

import { readableOrigin } from "./reportedOrigin.ts";
import { libraryCall } from "./saveWriters.ts";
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

export function resultReceiptKeys(body: string) {
  if (
    !/(?:Recorded|SavingToLibrary|SavedToLibrary|ArchivedInLibrary|CommentedInLibrary)/u.test(body)
  ) {
    return null;
  }

  const keys = [];

  for (const [json] of body.matchAll(/\{[^{}]{1,1024}\}/gu)) {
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

export function receiptKeys(event: Event) {
  return event.kind === "result" ? resultReceiptKeys(event.body) : null;
}

interface Receipt {
  readonly owner: Statement.Fragment;
  readonly key: Statement.Fragment;
  readonly written?: Statement.Fragment;
  readonly library?: { readonly tool: "save" | "comment"; readonly legacy?: Statement.Fragment };
  readonly at: Statement.Fragment;
}

const nearbyEvents = 4;

export const nearestModel = (
  sql: SqlClient.SqlClient,
) => sql`coalesce(saved.model,(select m.details::json->>'model'
  from history_events m where m.owner=s.owner and m.session=s.session and m.ordinal<s.events
    and m.ordinal between saved.ordinal-${nearbyEvents} and saved.ordinal+${nearbyEvents}
    and m.kind in ('assistant','call') and m.details::json->>'model' is not null
  order by abs(m.ordinal-saved.ordinal),m.ordinal limit 1))`;

export function receiptSessions(
  sql: SqlClient.SqlClient,
  receipt: Receipt,
  opened: typeof SessionId.Type | null = null,
  saves?: Statement.Fragment,
) {
  const { owner, key, written, at, library } = receipt;
  const shown = library?.legacy ? sql`array[${key},${library.legacy}]` : sql`array[${key}]`;
  const matched = written ? sql`${shown}||array[${written}]` : shown;

  const link = saves ? sql`c.id` : sql`null::uuid`;

  const changes = saves
    ? sql`cross join lateral unnest(e.record_receipts) r(key)
      join (${saves}) c on c.id::text=right(r.key,36)`
    : sql``;

  const matches = saves
    ? sql`e.record_receipts && array(select unnest(${matched}) from (${saves}) c) and r.key=any(${matched})`
    : sql`e.record_receipts && (${matched})`;

  const call = library
    ? sql`left join history_events k on e.kind='result' and k.owner=e.owner and k.session=e.session
      and k.kind='call' and k.ordinal<e.ordinal
      and k.details::json->>'call'=e.details::json->>'call'
      and ${libraryCall(sql, library.tool, sql`k.details::json->>'name'`, sql`k.body`)}`
    : sql``;

  const model = library ? sql`coalesce(k.details,e.details)::json->>'model'` : sql`null::text`;
  const verified = library ? sql`and (e.kind='call' or k.ordinal is not null)` : sql``;

  const preferred = sql`session is not distinct from ${opened}::uuid desc,held_before desc,
    fork_seen_at nulls first,active_at nulls first,session`;

  return sql`select link,
        (array_agg(session order by ${preferred}))[1] as session,
        (array_agg(ordinal order by ${preferred}))[1] as ordinal,
        (array_agg(model order by ${preferred}))[1] as model
      from (
        select *,bool_or(held_before) over (partition by link,conversation) as made_save
        from (
          select *,bool_or(shown) over (partition by link) as any_shown from (
            select link,e.session,conversation,fork_seen_at,active_at,held_before,
              bool_or(receipt) as shown,
              (array_agg(model order by receipt desc,case when receipt then ordinal else -ordinal end))[1] as model,
              coalesce(min(ordinal) filter (where receipt),max(ordinal)) as ordinal
            from (
              select ${link} as link,e.owner,e.session,e.ordinal,${at} as at,
                e.record_receipts && ${shown} as receipt, ${model} as model
              from history_events e ${changes} ${call}
              where e.owner=${owner} and e.record_receipts is not null and ${matches} ${verified}
            ) e join lateral (
              select coalesce(copy_of,session) as conversation,fork_seen_at,active_at,
                fork_seen_at is null or e.at>fork_seen_at as held_before
              from history_sessions where owner=e.owner and session=e.session and e.ordinal<events
                ${saves ? sql`` : sql`offset 0`}
            ) h on true
            group by link,session,conversation,fork_seen_at,active_at,held_before
          ) matches
        ) found where shown or not any_shown
      ) holders
      where made_save
      group by link having count(distinct conversation)=1`;
}

export function readableSource(
  sql: SqlClient.SqlClient,
  reader: HistoryReader,
  receipt: Receipt,
  opened: typeof SessionId.Type | null = null,
) {
  const visible = readableBy(sql, reader, "s");

  return sql`(select json_build_object('session',s.session,'title',s.title,'tool',s.tool,'machine',s.machine,'from',saved.ordinal,
      'numbering',s.numbering ${receipt.library ? sql`, 'model',${nearestModel(sql)}` : sql``})
    from (${receiptSessions(sql, receipt, opened)}) saved join retained_history_sessions s using(session)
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
