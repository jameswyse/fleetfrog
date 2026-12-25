import { Effect, Option, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { LibraryArchiveReceipt, LibrarySaveReceipt } from "@fleetfrog/protocol/library/libraryItem";
import { RecordReceipt } from "@fleetfrog/protocol/projects";

import { readableBy } from "./visibleHistory.ts";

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
    !/"(?:Recorded|SavingToLibrary|ArchivedInLibrary)"/u.test(event.body)
  ) {
    return null;
  }

  const keys = [];

  for (const [json] of event.body.matchAll(/\{[^{}]{1,1024}\}/gu)) {
    const receipt = decodeReceipt(json);

    if (Option.isNone(receipt)) {
      continue;
    }

    if (receipt.value.status === "SavingToLibrary") {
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

const holdsReceipt = (
  sql: SqlClient.SqlClient,
  { key, written }: Pick<Receipt, "key" | "written">,
) => sql`e.record_receipts is not null and e.record_receipts && array[${key},${written}]`;

export const receiptPlace = (
  sql: SqlClient.SqlClient,
  receipt: Receipt,
  session: typeof SessionId.Type,
) => sql`(select ${firstPlace(sql, receipt)} from history_events e
  join history_sessions h using(owner,session)
  where e.owner=${receipt.owner} and e.session=${session} and e.ordinal<h.events
    and ${holdsReceipt(sql, receipt)})`;

export function readableSource(sql: SqlClient.SqlClient, reader: HistoryReader, receipt: Receipt) {
  const { owner, key, at } = receipt;
  const visible = readableBy(sql, reader, "s");

  const earliest = sql`fork_seen_at nulls first,active_at nulls first,session`;

  return sql`(select json_build_object('session',s.session,'title',s.title,'tool',s.tool,'machine',s.machine,'from',saved.ordinal,
      'numbering',s.numbering)
    from (
      select (array_agg(session order by ${earliest}))[1] as session,
        (array_agg(ordinal order by ${earliest}))[1] as ordinal
      from (
        select h.session,h.copy_of,h.fork_seen_at,h.active_at,
          h.fork_seen_at is null or ${at}>h.fork_seen_at as held_before,
          bool_or(e.record_receipts @> array[${key}]) as shown,
          ${firstPlace(sql, receipt)} as ordinal,
          bool_or(bool_or(e.record_receipts @> array[${key}])) over () as any_shown
        from history_events e join history_sessions h using(owner,session)
        where e.owner=${owner} and e.ordinal<h.events
          and ${holdsReceipt(sql, receipt)}
        group by h.owner,h.session
      ) found
      where held_before and (shown or not any_shown)
      having count(distinct coalesce(copy_of,session))=1
    ) saved join retained_history_sessions s using(session)
    where ${visible})`;
}

export const receiptSource = Effect.fnUntraced(function* (
  caller: CurrentCaller["Service"],
  receipt: Receipt,
) {
  const sql = yield* SqlClient.SqlClient;

  return yield* caller.history.pipe(
    Effect.map((projects) => readableSource(sql, { owner: caller.owner, projects }, receipt)),
    Effect.catchTag("Denied", () => Effect.succeed(sql`null`)),
  );
});
