import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const clientSettings = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`alter table project_grants add column settings_write boolean not null default false
    check (not settings_write or project_ids is null)`;
  yield* sql`alter table client_sign_ins add column settings_write boolean not null default false`;
  yield* sql`alter table hub_events add column client_label text`;
});
