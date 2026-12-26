import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const clientFleetActions = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`alter table project_grants add column fleet_actions boolean not null default false
    check (not fleet_actions or project_ids is null)`;
  yield* sql`alter table client_sign_ins add column fleet_actions boolean not null default false`;
  yield* sql`alter table action_batches add column client_label text`;
});
