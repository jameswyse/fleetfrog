import { createHash, randomUUID } from "node:crypto";

import { Array, DateTime, Effect, Schedule, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { UserId } from "@fleetfrog/protocol/domain/user";

import { readLatestResets } from "../../limits/limitResets.ts";
import { readMenuAccounts } from "../../limits/machineLimits.ts";
import { JsonColumn } from "../../persistence/database.ts";
import { outliveFailures } from "../../persistence/repeatInBackground.ts";
import { logStorageFailure } from "../../persistence/storageFailure.ts";
import { mobileOffset, mobileZone } from "../mobileWork.ts";
import { Destination, PhonePush } from "./applePush.ts";
import { approvalMessage, resetMessage } from "./messages.ts";
import { waitingApprovals } from "./waitingApprovals.ts";

import type { Notification, SendNotification } from "./applePush.ts";

const History = Schema.Struct({
  day: Schema.String,
  count: Schema.Int,
  retryAt: Schema.optionalKey(Schema.Int),
  covered: Schema.Array(Schema.String),
});

const Sent = JsonColumn(Schema.Struct({ approvals: History, resets: History }));
const encode = Schema.encodeSync(Sent);

const Device = Schema.Struct({
  id: Schema.String,
  owner: UserId,
  expiresAt: Schema.DateTimeUtcFromString,
  revision: Schema.String,
  destination: JsonColumn(Destination),
  timeZone: mobileZone,
  approvals: Schema.NullOr(Schema.DateTimeUtcFromDate),
  resets: Schema.NullOr(Schema.DateTimeUtcFromDate),
  sent: Schema.NullOr(Sent),
});

const decodeDevice = Schema.decodeUnknownEffect(Device);

function today(day: string, history?: typeof History.Type): typeof History.Type {
  return history?.day === day ? history : { day, count: 0, covered: history?.covered ?? [] };
}

const available = (history: typeof History.Type, now: DateTime.Utc) =>
  history.count < 3 && (history.retryAt ?? 0) <= now.epochMilliseconds;

function daytime(now: DateTime.Utc, zone: DateTime.TimeZone) {
  const local = DateTime.setZone(now, zone);
  const hour = DateTime.getPart(local, "hour");

  return hour >= 8 && hour < 21 ? DateTime.formatIsoDate(local) : null;
}

const deliver = Effect.fnUntraced(function* (
  device: typeof Device.Type,
  send: SendNotification,
  now: DateTime.Utc,
) {
  const sql = yield* SqlClient.SqlClient;
  const zone = mobileOffset(device.timeZone)?.zone ?? DateTime.zoneMakeNamedUnsafe(device.timeZone);
  const day = daytime(now, zone);

  if (!day) {
    return;
  }

  const { owner, id } = device;
  let revision = device.revision;

  const sent = {
    approvals: today(day, device.sent?.approvals),
    resets: today(day, device.sent?.resets),
  };

  const notify = Effect.fnUntraced(function* (
    message: Notification,
    covered: readonly string[],
    items: readonly { readonly id: string; readonly expiresAt: DateTime.Utc }[],
  ) {
    const at = yield* DateTime.now;

    if (daytime(at, zone) !== day) {
      return false;
    }

    const local = DateTime.setZone(at, zone);
    const quiet = DateTime.setParts(local, { hour: 21, minute: 0, second: 0, millisecond: 0 });

    const expiration = Math.floor(
      Math.min(
        at.epochMilliseconds + 3_600_000,
        quiet.epochMilliseconds,
        device.expiresAt.epochMilliseconds,
        ...items.map((item) => item.expiresAt.epochMilliseconds),
      ) / 1000,
    );

    if (expiration * 1000 <= at.epochMilliseconds) {
      return false;
    }

    const eligible = items.map((item) => item.id).toSorted();

    const collapseId = createHash("sha256")
      .update(JSON.stringify([device.destination.route, message.topic, eligible]))
      .digest("base64url");

    const history = sent[message.topic];
    sent[message.topic] = { day, covered, count: history.count + 1 };

    const pending =
      message.topic === "approvals"
        ? sql`exists (select 1 from approval_requests where owner=${owner} and ${sql.in("id", eligible)}
          and decision is null and expires_at>now() and requested_at<=now()-interval '2 minutes')`
        : sql`true`;

    const next = randomUUID();

    const claimed =
      yield* sql`update mobile_notifications n set sent=${encode(sent)},revision=${next}
      from dashboard_sessions s where s.device_id=n.device_id and s.expires_at::timestamptz>now()
      and n.device_id=${id} and n.revision=${revision} and ${pending} returning n.device_id`;

    if (!claimed.length) {
      return false;
    }

    revision = next;

    const result = yield* sql.withTransaction(
      Effect.gen(function* () {
        const current =
          yield* sql`select 1 from mobile_notifications where device_id=${id} and revision=${next} for share`;

        if (!current.length || expiration * 1000 <= (yield* DateTime.now).epochMilliseconds) {
          return null;
        }

        return yield* send(device.destination, message, { expiration, collapseId });
      }),
    );

    if (result === null) {
      return false;
    }

    if (result === "gone") {
      yield* sql`delete from mobile_notifications where device_id=${id} and revision=${revision}`;

      return false;
    }

    if (result === "failed") {
      sent[message.topic] = {
        ...history,
        retryAt: DateTime.add(at, { minutes: 15 }).epochMilliseconds,
      };
      yield* sql`update mobile_notifications set sent=${encode(sent)} where device_id=${id} and revision=${revision}`;
    }

    return true;
  });

  if (device.approvals && available(sent.approvals, now)) {
    const { covered } = sent.approvals;
    const { pending, eligible } = yield* waitingApprovals(owner, device.approvals, now, covered);

    if (
      eligible.length &&
      !(yield* notify(
        approvalMessage,
        [...covered.filter((item) => pending.includes(item)), ...eligible.map((item) => item.id)],
        eligible,
      ))
    ) {
      return;
    }
  }

  if (device.resets && available(sent.resets, now)) {
    const accounts = yield* readMenuAccounts(owner, new Map(), now);
    const recent = yield* readLatestResets(owner, now, accounts, device.resets);
    const fresh = recent.filter((item) => !sent.resets.covered.includes(item.id));

    if (Array.isArrayNonEmpty(fresh)) {
      yield* notify(
        resetMessage(fresh, zone),
        recent.map((item) => item.id),
        fresh.map((item) => ({
          id: item.id,
          expiresAt: item.nextResetAt
            ? DateTime.min(item.nextResetAt, item.expiresAt)
            : item.expiresAt,
        })),
      );
    }
  }
});

export const sendNotifications = Effect.fn("Mobile.sendNotifications")(function* (
  send: SendNotification,
) {
  const sql = yield* SqlClient.SqlClient;

  const subscriptions =
    yield* sql`select device_id as id,user_id as owner,expires_at as "expiresAt",revision,destination,time_zone as "timeZone",
      approvals_since as approvals,resets_since as resets,sent
    from mobile_notifications join dashboard_sessions using(device_id)
    where expires_at>${DateTime.formatIso(yield* DateTime.now)} and notification_consent and destination is not null`;

  yield* Effect.forEach(
    subscriptions,
    (row) =>
      decodeDevice(row).pipe(
        Effect.flatMap((device) =>
          DateTime.now.pipe(Effect.flatMap((now) => deliver(device, send, now))),
        ),
        Effect.catch(logStorageFailure),
      ),
    { concurrency: 4, discard: true },
  );
});

export const keepSendingNotifications = Effect.gen(function* () {
  const { send } = yield* PhonePush;

  if (send) {
    yield* outliveFailures(sendNotifications(send), "Sending phone notifications").pipe(
      Effect.repeat(Schedule.spaced("30 seconds")),
    );
  }
});
