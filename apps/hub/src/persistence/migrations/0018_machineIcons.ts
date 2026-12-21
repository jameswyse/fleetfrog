import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const machineIcons = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table machines add column custom_icon_json text`;
  yield* sql`update machines
    set custom_icon_json = case custom_kind
      when 'linux' then '{"_tag":"Logo","name":"linux"}'
      when 'mac-mini' then '{"_tag":"Device","name":"mini-pc"}'
      else json_build_object('_tag', 'Device', 'name', custom_kind)::text
    end
    where custom_kind is not null`;
  yield* sql`alter table machines drop column custom_kind`;
  yield* sql`
    create table machine_images (
      machine_id text primary key references machines (id) on delete cascade,
      id text not null,
      media_type text not null,
      data bytea not null
    )
  `;
  yield* sql`create index machine_images_id on machine_images (id)`;
});
