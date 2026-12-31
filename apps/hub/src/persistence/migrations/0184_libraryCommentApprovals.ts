import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { resultReceiptKeys } from "../../history/receiptSources.ts";

const decodeResults = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      owner: Schema.String,
      session: Schema.String,
      ordinal: Schema.Int,
      body: Schema.String,
    }),
  ),
);

const batchSize = 500;

export const libraryCommentApprovals = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table library_changes add column client_label text`;
  yield* sql`alter table library_comments add column client_label text`;
  yield* sql`update library_changes c set client_label=g.label from project_grants g
    where g.owner=c.owner and g.id=c.saved_by`;
  yield* sql`update library_comments c set client_label=g.label from project_grants g
    join library_items i on i.owner=g.owner where i.id=c.item_id and g.id=c.written_by`;

  yield* sql`declare escaped_receipts no scroll cursor for
    select owner,session,ordinal,body from history_events
    where kind='result' and strpos(body,chr(92)||'"')>0
      and (body like '%SavedToLibrary%' or body like '%SavingToLibrary%')`;

  yield* Effect.gen(function* () {
    const results =
      yield* sql`fetch forward ${sql.literal(String(batchSize))} from escaped_receipts`.pipe(
        Effect.flatMap(decodeResults),
      );

    const receipts = results.flatMap(({ body, ...event }) =>
      (resultReceiptKeys(body) ?? [])
        .filter((key) => key.startsWith("library:"))
        .map((key) => ({ ...event, key })),
    );

    if (receipts.length) {
      yield* sql`update history_events e set record_receipts=array(
        select distinct key from unnest(e.record_receipts||r.keys) key
      ) from (select owner,session,ordinal,array_agg(key) as keys from jsonb_to_recordset(${JSON.stringify(receipts)}::jsonb)
        as pairs(owner text,session uuid,ordinal integer,key text) group by owner,session,ordinal) r
        where e.owner=r.owner and e.session=r.session and e.ordinal=r.ordinal`;
    }

    return results.length;
  }).pipe(Effect.repeat({ until: (count) => count < batchSize }));

  yield* sql`close escaped_receipts`;
});
