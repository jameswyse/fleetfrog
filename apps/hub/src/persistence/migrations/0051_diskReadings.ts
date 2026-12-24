import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const diskReadings = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table machine_readings add column disks_json text not null default '{}'`;
  yield* sql`alter table machine_readings alter column disks_json drop default`;
  yield* sql`update machine_readings
    set disks_json = jsonb_build_object(
      reported.disk->>'name', round(machine_readings.disk * (reported.disk->>'totalBytes')::numeric)::bigint
    )::text
    from (
      select id, usage_json::jsonb->'disks'->0 as disk from machines
      where jsonb_array_length(usage_json::jsonb->'disks') = 1
    ) as reported
    where machine_readings.machine_id = reported.id and machine_readings.disk is not null`;
  yield* sql`alter table machine_readings drop column disk`;
});
