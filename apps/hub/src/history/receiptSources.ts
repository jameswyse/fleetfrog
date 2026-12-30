import { Effect, Option, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { LibraryArchiveReceipt, LibrarySaveReceipt } from "@fleetfrog/protocol/library/libraryItem";
import { RecordReceipt } from "@fleetfrog/protocol/projects";

import { readableOrigin } from "./reportedOrigin.ts";
import { historyReader, readableBy } from "./visibleHistory.ts";

import type { Statement } from "effect/sql";

import type { CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";
import type { Event, SessionId } from "@fleetfrog/protocol/domain/history";

import type { HistoryReader } from "./visibleHistory.ts";

const decodeReceipt = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Union([RecordReceipt, LibrarySaveReceipt, LibraryArchiveReceipt])),
  { onExcessProperty: "error" },
);

export function receiptKeys(event: Event) {
  if (
    event.kind !== "result" ||
    !/"(?:Recorded|SavingToLibrary|SavedToLibrary|ArchivedInLibrary)"/u.test(event.body)
  ) {
    return null;
  }

  const keys = [];

  for (const [json] of event.body.matchAll(/\{[^{}]{1,1024}\}/gu)) {
    const receipt = decodeReceipt(json);

    if (Option.isNone(receipt)) {
      continue;
    }

    if ("save" in receipt.value) {
      keys.push(`library:${receipt.value.item}:${receipt.value.save}`);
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
  readonly written: Statement.Fragment;
  readonly at: Statement.Fragment;
}

const firstPlace = (sql: SqlClient.SqlClient, { key }: Pick<Receipt, "key">) =>
  sql`coalesce(min(e.ordinal) filter (where e.record_receipts @> array[${key}]),max(e.ordinal))`;

export function readableSource(
  sql: SqlClient.SqlClient,
  reader: HistoryReader,
  receipt: Receipt,
  opened: typeof SessionId.Type | null = null,
) {
  const { owner, key, written, at } = receipt;
  const visible = readableBy(sql, reader, "s");

  const preferred = sql`session is not distinct from ${opened}::uuid desc,held_before desc,
    fork_seen_at nulls first,active_at nulls first,session`;

  return sql`(select json_build_object('session',s.session,'title',s.title,'tool',s.tool,'machine',s.machine,'from',saved.ordinal,
      'numbering',s.numbering)
    from (
      select (array_agg(session order by ${preferred}))[1] as session,
        (array_agg(ordinal order by ${preferred}))[1] as ordinal
      from (
        select *,bool_or(held_before) over (partition by conversation) as made_save
        from (
        select h.session,coalesce(h.copy_of,h.session) as conversation,h.fork_seen_at,h.active_at,
          h.fork_seen_at is null or ${at}>h.fork_seen_at as held_before,
          bool_or(e.record_receipts @> array[${key}]) as shown,
          ${firstPlace(sql, receipt)} as ordinal,
          bool_or(bool_or(e.record_receipts @> array[${key}])) over () as any_shown
        from history_events e cross join lateral (
          select session,copy_of,fork_seen_at,active_at from history_sessions
          where owner=e.owner and session=e.session and e.ordinal<events offset 0
        ) h
        where e.owner=${owner} and e.record_receipts is not null
          and e.record_receipts && array[${key},${written}]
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
