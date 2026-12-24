import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const everyDisk = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`update machines
    set usage_json = ((usage_json::jsonb - 'disk') || jsonb_build_object('disks',
      case jsonb_typeof(usage_json::jsonb->'disk')
        when 'object' then jsonb_build_array('{"name": "Disk", "holdsHome": true}' || (usage_json::jsonb->'disk'))
        else '[]'
      end))::text
    where usage_json is not null`;
  yield* sql`alter table machines
    add column disk_figure_json text not null default '{"_tag":"AllDisks"}'`;
});
