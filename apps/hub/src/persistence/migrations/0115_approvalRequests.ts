import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const approvalRequests = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`create table approval_requests (
    id text primary key,
    owner text not null,
    client text not null,
    action text not null,
    target text not null,
    name text not null,
    machine text,
    input_json text not null,
    reason text,
    seen_json text,
    asked_revision text not null,
    requested_at timestamptz not null default now(),
    expires_at timestamptz not null,
    decision text check (decision in ('Approved','Declined')),
    decided_at timestamptz,
    batch_id text references action_batches(id) on delete set null,
    approved_revision text,
    foreign key (owner,client) references project_grants(owner,id) on delete cascade,
    check (case when decision is null
      then decided_at is null and batch_id is null and approved_revision is null and seen_json is not null
      else decided_at is not null and reason is null and seen_json is null end)
  )`;
  yield* sql`create index approval_requests_client on approval_requests(owner,client)`;
  yield* sql`create index approval_requests_batch on approval_requests(batch_id)`;
});
