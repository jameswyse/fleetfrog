import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const containers = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table project_grants add column containers_read boolean not null default false`;
  yield* sql`create table container_snapshots (
    machine_id text primary key references machines(id) on delete cascade,
    status text not null,
    sampled_at timestamptz,
    inventory_json text,
    revision bigint not null default 1
  )`;
});
