import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const sessionQueueAndGuards = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`drop index uncounted_sessions`;
  yield* sql`create index uncounted_sessions on history_sessions(active_at desc nulls last)
    where counted_chain is distinct from chain`;

  yield* sql`alter table library_items
    drop constraint library_items_parent_id_fkey,
    add constraint library_items_parent_id_fkey foreign key (parent_id) references library_items`;

  yield* sql`alter table users add constraint users_role_check check (role in ('admin','user'))`;
});
