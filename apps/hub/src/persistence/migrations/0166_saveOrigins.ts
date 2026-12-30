import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const saveOrigins = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`alter table project_grants add column cli_machine text references machines(id) on delete set null`;
  yield* sql`alter table library_versions add column reported_origin jsonb`;
  yield* sql`alter table library_archives add column reported_origin jsonb`;
  yield* sql`alter table project_records add column reported_origin jsonb`;

  yield* sql`with hosts as (
    select regexp_replace(info_json::json->>'hostname','[.]local$','') as hostname,
      min(id) as machine,min(paired_at::timestamptz) as paired
    from machines group by 1 having count(*)=1
  )
  update project_grants g set cli_machine=h.machine from hosts h
    where g.signed_in_through ~ '^127[.]0[.]0[.]1(:[0-9]+)?$' and g.signed_in_at>=h.paired
      and h.hostname ~ '^[a-zA-Z0-9][a-zA-Z0-9.-]{0,81}$'
      and g.label='FleetFrog CLI on '||h.hostname`;

  const origin = sql`jsonb_build_object('app','FleetFrog CLI','machine',g.cli_machine)`;
  yield* sql`update library_versions v set reported_origin=${origin}
    from project_grants g,library_items i where v.item_id=i.id and i.owner=g.owner
      and v.saved_by=g.id and g.cli_machine is not null and v.started_at>=g.signed_in_at`;
  yield* sql`update library_archives a set reported_origin=${origin}
    from project_grants g,library_items i where a.item_id=i.id and i.owner=g.owner
      and a.archived_by=g.id and g.cli_machine is not null and a.archived_at>=g.signed_in_at`;
  yield* sql`update project_records r set reported_origin=${origin}
    from project_grants g where r.owner=g.owner and r.recorded_by::text=g.id
      and g.cli_machine is not null and r.recorded_at>=g.signed_in_at`;
});
