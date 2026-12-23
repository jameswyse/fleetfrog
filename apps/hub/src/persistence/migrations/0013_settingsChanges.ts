import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const settingsChanges = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`update hub_events
    set event_json = replace(event_json, '"polling":', '"patch":')
    where position('"_tag":"PollingChanged"' in event_json) > 0`;
  yield* sql`update hub_events
    set event_json = replace(event_json, '"cleanup":{', '"change":{"_tag":"Replaced",')
    where position('"_tag":"CleanupChanged"' in event_json) > 0`;
});
