import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const alerts = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table alerts (
    id uuid primary key,
    condition text not null,
    subject text not null,
    machine_id text references machines(id) on delete set null,
    level text not null check (level in ('critical','warning')),
    title text not null,
    detail text not null,
    path text not null,
    started_at timestamptz not null,
    ended_at timestamptz,
    ended_because text check (ended_because in ('cleared','removed','turnedOff')),
    dismissed_at timestamptz,
    check ((ended_at is null) = (ended_because is null)),
    check (ended_at >= started_at)
  )`;
  yield* sql`create unique index alerts_open on alerts(condition, md5(subject)) where ended_at is null`;
  yield* sql`create index alerts_ended on alerts(ended_at) where ended_at is not null`;
});
