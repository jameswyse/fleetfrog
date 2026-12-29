import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const connectedDevices = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table dashboard_sessions add column device_id uuid unique,
    add column device_label text, add check ((device_id is null) = (device_label is null))`;
  yield* sql`update dashboard_sessions set device_id=gen_random_uuid(), device_label='FleetFrog app'
    where starts_with(token_hash, 'mobile-read:')`;
});
