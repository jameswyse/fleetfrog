import { Effect, Option, Schema, Struct } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";

import { JsonColumn } from "../../persistence/database.ts";
import { httpStorage } from "../../persistence/storageFailure.ts";
import { mobileAccount, mobileUnauthorized, signedInHeaders } from "../mobileSessions.ts";
import { mobileZone } from "../mobileWork.ts";
import { Destination, PhonePush } from "./applePush.ts";

const choices = Schema.Struct({
  ...Destination.fields,
  timeZone: mobileZone,
  approvals: Schema.Boolean,
  resets: Schema.Boolean,
});

const registration = HttpServerRequest.schemaBodyJson(
  Schema.Union([
    Schema.Struct({ approvals: Schema.Literal(false), resets: Schema.Literal(false) }),
    choices,
  ]),
);

const encodeDestination = Schema.encodeSync(JsonColumn(Destination));

const readSubscription = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      id: Schema.String,
      allowed: Schema.Boolean,
      approvals: Schema.Boolean,
      resets: Schema.Boolean,
    }),
  ),
);

const empty = (status: number) =>
  HttpServerResponse.empty({ status, headers: { "cache-control": "no-store" } });

export const subscription = Effect.gen(function* () {
  if (!(yield* PhonePush).send) {
    return empty(404);
  }

  const account = yield* mobileAccount;

  if (!account) {
    return yield* mobileUnauthorized;
  }

  const sql = yield* SqlClient.SqlClient;
  const request = yield* HttpServerRequest.HttpServerRequest;

  const [device] = yield* sql`select device_id as id,notification_consent as allowed,
    approvals_since is not null as approvals,resets_since is not null as resets
    from dashboard_sessions left join mobile_notifications using(device_id)
    where token_hash=${account.hash} and device_id is not null and expires_at::timestamptz>now()`.pipe(
    Effect.flatMap(readSubscription),
  );

  if (!device) {
    return yield* mobileUnauthorized;
  }

  const headers = signedInHeaders(account.expiresAt);

  if (request.method === "GET") {
    return HttpServerResponse.jsonUnsafe(Struct.omit(device, ["id"]), { headers });
  }

  if (!device.allowed) {
    return empty(403);
  }

  const input = yield* registration.pipe(Effect.option);

  if (Option.isNone(input)) {
    return empty(400);
  }

  const settings = input.value;

  if (!settings.approvals && !settings.resets) {
    yield* sql`update mobile_notifications set destination=null, time_zone=null,
      approvals_since=null, resets_since=null, revision=gen_random_uuid() where device_id=${device.id}`;

    return HttpServerResponse.empty({ status: 204, headers });
  }

  const destination = encodeDestination(Struct.pick(settings, ["token", "route", "environment"]));

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`lock table mobile_notifications in share row exclusive mode`;

      const saved =
        yield* sql`insert into mobile_notifications(device_id,destination,time_zone,approvals_since,resets_since)
        select device_id,${destination},${settings.timeZone},
          case when ${settings.approvals} then now() end,case when ${settings.resets} then now() end
        from dashboard_sessions where device_id=${device.id} and notification_consent and expires_at::timestamptz>now()
        on conflict(device_id) do update set destination=excluded.destination,time_zone=excluded.time_zone,
          approvals_since=case when ${settings.approvals} then coalesce(mobile_notifications.approvals_since,now()) end,
          resets_since=case when ${settings.resets} then coalesce(mobile_notifications.resets_since,now()) end,
          revision=gen_random_uuid() returning device_id`;

      if (!saved.length) {
        return yield* mobileUnauthorized;
      }

      yield* sql`with previous as (
        delete from mobile_notifications n using dashboard_sessions s
        where n.device_id=s.device_id and n.device_id<>${device.id}
          and n.destination::jsonb->>'token'=${settings.token}
          and n.destination::jsonb->>'environment'=${settings.environment}
        returning n.sent,n.approvals_since,n.resets_since,s.user_id=${account.owner} as same_owner
      )
      update mobile_notifications n set
        sent=case when previous.same_owner and previous.sent is not null then previous.sent else n.sent end,
        approvals_since=case when ${settings.approvals} then
          coalesce(case when previous.same_owner then previous.approvals_since end,now()) end,
        resets_since=case when ${settings.resets} then
          coalesce(case when previous.same_owner then previous.resets_since end,now()) end
      from previous where n.device_id=${device.id}`;

      return HttpServerResponse.empty({ status: 204, headers });
    }),
  );
}).pipe(httpStorage);
