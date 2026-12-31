import { DateTime, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { ConnectedDevice } from "@fleetfrog/protocol/dashboard/rpcs";

import type { UserId } from "@fleetfrog/protocol/domain/user";

export const connectedDevices = Effect.fn("Mobile.connectedDevices")(function* (owner: UserId) {
  const sql = yield* SqlClient.SqlClient;
  const now = DateTime.formatIso(yield* DateTime.now);

  return yield* sql`select device_id as id, device_label as label, created_at as "connectedAt"
    from dashboard_sessions where user_id = ${owner} and device_id is not null and expires_at > ${now}
    order by created_at desc`.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(ConnectedDevice))),
  );
});

export const disconnectDevice = Effect.fn("Mobile.disconnectDevice")(function* (
  owner: UserId,
  id: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const now = DateTime.formatIso(yield* DateTime.now);

  yield* sql`with expired as (
    delete from disconnected_devices where expires_at <= ${now}
  ), ended as (
    delete from dashboard_sessions where user_id = ${owner} and device_id = ${id}
    returning token_hash, expires_at
  )
  insert into disconnected_devices(token_hash, expires_at)
    select token_hash, expires_at from ended where expires_at > ${now}`;
});
