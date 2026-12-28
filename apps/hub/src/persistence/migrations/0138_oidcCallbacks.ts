import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const oidcCallbacks = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table oidc_callbacks (
    state_hash text primary key,
    account_hash text not null,
    expires_at timestamptz not null,
    destination text
  )`;
  yield* sql`create index oidc_callbacks_account on oidc_callbacks(account_hash)`;
  yield* sql`create index oidc_callbacks_expiry on oidc_callbacks(expires_at)`;
});
