import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const machineReadings = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`update machines
    set usage_json = (usage_json::jsonb || '{"cpuUsedShare": null}')::text
    where usage_json is not null`;
  yield* sql`
    create table machine_readings (
      machine_id text not null references machines (id) on delete cascade,
      at timestamptz not null,
      cpu real,
      memory real,
      disk real,
      primary key (machine_id, at)
    )
  `;
});
