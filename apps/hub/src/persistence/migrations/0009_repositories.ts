import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

const machineReadings = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      id: Schema.String,
      t3code_json: Schema.fromJsonString(Schema.Unknown, {
        reviver: (key, value: unknown) => (key === "icon" ? null : value),
      }),
    }),
  ),
);

export const repositories = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table settings rename column open_project_layout_json to open_repository_layout_json`;
  yield* sql`alter table settings rename column open_project_layout_revision to open_repository_layout_revision`;
  yield* sql`alter table users rename column project_layout_json to repository_layout_json`;
  yield* sql`alter table users rename column project_layout_revision to repository_layout_revision`;
  yield* sql`update hub_events
    set event_json = replace(event_json, '"_tag":"ProjectFolderCreated"', '"_tag":"RepositoryFolderCreated"')
    where position('"_tag":"ProjectFolderCreated"' in event_json) > 0`;
  yield* sql`update hub_events
    set event_json = (event_json::jsonb #- '{integrations,t3Code,projectAppearance}')::text
    where position('"_tag":"IntegrationsChanged"' in event_json) > 0`;
  yield* sql`update settings
    set integrations_json = (integrations_json::jsonb #- '{t3Code,projectAppearance}')::text
    where integrations_json is not null`;

  const readings =
    yield* sql`select id, t3code_json from machines where t3code_json like '%"icon":{%'`.pipe(
      Effect.flatMap(machineReadings),
    );

  for (const row of readings) {
    yield* sql`update machines set t3code_json = ${JSON.stringify(row.t3code_json)} where id = ${row.id}`;
  }

  yield* sql`drop table project_icons`;
});
