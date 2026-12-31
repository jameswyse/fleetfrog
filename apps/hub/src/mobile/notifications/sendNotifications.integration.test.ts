import { randomBytes, randomUUID } from "node:crypto";

import { Clock, DateTime, Deferred, Effect, Fiber, Layer } from "effect";
import { HttpServerRequest } from "effect/http";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { OpenReviews } from "../../approvals/openReviews.ts";
import { recordResets } from "../../limits/limitResets.ts";
import { overlapWrites, TestDatabase } from "../../persistence/testDatabase.ts";
import { mobileSessionHash } from "../mobileSessions.ts";
import { PhonePush } from "./applePush.ts";
import { sendNotifications } from "./sendNotifications.ts";
import { subscription } from "./subscription.ts";

import type { Notification } from "./applePush.ts";

const setup = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const owner = UserId.make(randomUUID());
  const device = randomUUID();
  const client = randomUUID();

  const destination = {
    route: randomUUID(),
    token: "ab".repeat(32),
    environment: "production",
  } as const;

  const now = yield* DateTime.now;

  const localHour = (value: number, at = now) => {
    const hour = DateTime.getPartUtc(at, "hour");
    const offset = ((value - hour + 36) % 24) - 12;

    const zone =
      "GMT" + (offset < 0 ? "-" : "+") + String(Math.abs(offset)).padStart(2, "0") + ":00";

    return sql`update mobile_notifications set time_zone=${zone}`;
  };

  yield* sql`insert into users(id,email,display_name,role,created_at)
    values (${owner},'owner@example.test','Owner','user',now())`;
  yield* sql`insert into dashboard_sessions(token_hash,user_id,device_id,device_label,created_at,expires_at,notification_consent)
    values ('mobile-read:example',${owner},${device},'Phone',${DateTime.formatIso(now)},${DateTime.formatIso(DateTime.add(now, { hours: 1 }))},true)`;
  yield* sql`insert into mobile_notifications(device_id,destination,time_zone,approvals_since,resets_since)
    values(${device},${JSON.stringify(destination)},'UTC',now()-interval '2 days',now()-interval '2 days')`;
  yield* localHour(10);
  yield* sql`insert into project_grants(id,owner,token_hash,access,history_read,resource,signed_in_through,signed_in_at,fleet_actions)
    values (${client},${owner},'example','edit',true,'demo','localhost',now(),true)`;

  const ask = Effect.fnUntraced(function* (action = "DeleteProject", minutes = 3) {
    const id = randomUUID();
    yield* sql`insert into approval_requests(id,owner,client,action,target,name,input_json,seen_json,asked_revision,requested_at,expires_at)
       values(${id},${owner},${client},${action},${id},'Private project','{}','[]','example',
       now()-${minutes}*interval '1 minute',now()+interval '1 hour')`;

    return id;
  });

  const messages: Notification[] = [];

  const run = sendNotifications((target, message) =>
    Effect.sync(() => {
      assert.deepEqual(target, destination);
      messages.push(message);

      return "accepted" as const;
    }),
  );

  const reset = (account: string, hours: number, measured = now) => {
    const at = DateTime.subtract(measured, { hours });

    const sample = (readAt: DateTime.Utc, usedPercent: number) =>
      recordResets({
        owner,
        account,
        tool: "codex",
        askedAt: null,
        reading: {
          readAt,
          plan: "pro",
          windows: [
            { name: null, minutes: 10080, usedPercent, resetsAt: null },
            { name: "Short", minutes: 60, usedPercent, resetsAt: null },
          ],
        },
      });

    return sample(DateTime.subtract(at, { minutes: 5 }), 80).pipe(Effect.andThen(sample(at, 0)));
  };

  return { sql, owner, destination, localHour, ask, run, messages, reset };
});

const services = Layer.merge(TestDatabase, OpenReviews.layer);

test(
  "new requests wait two minutes and skip open, decided and unauthorised requests",
  liveEffect(() =>
    Effect.gen(function* () {
      const { sql, owner, ask, run, messages } = yield* setup;
      const reviews = yield* OpenReviews;
      yield* ask("RemoveMachine");
      yield* ask("DeleteProject", 1);
      const open = yield* ask();
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* reviews.watch(owner, open);
          yield* run;
          assert.deepEqual(messages, []);
          yield* sql`update approval_requests set decision='Declined',decided_at=now(),seen_json=null where id=${open}`;
        }),
      );
      yield* run;
      assert.deepEqual(messages, []);
      yield* ask();
      yield* ask();
      yield* sql`update project_grants set access='read'`;
      yield* run;
      assert.deepEqual(messages, []);
      yield* sql`update project_grants set access='edit'`;
      yield* Effect.all([run, run], { concurrency: 2 });
      yield* run;
      assert.deepEqual(messages, [
        { topic: "approvals", title: "FleetFrog", body: "A request is waiting for your review." },
      ]);
      yield* ask();
      yield* sql`update dashboard_sessions set expires_at='2000-01-01T00:00:00.000Z'`;
      yield* run;
      assert.equal(messages.length, 1);
    }).pipe(Effect.provide(services)),
  ),
);

test(
  "morning summaries leave out stale resets and each topic gets its own three notifications",
  liveEffect(() =>
    Effect.gen(function* () {
      const { localHour, ask, run, messages, reset } = yield* setup;
      yield* localHour(21);
      yield* ask();
      yield* ask();
      yield* reset("too old", 25);
      yield* reset("week", 6);
      yield* run;
      yield* localHour(7);
      yield* run;
      assert.deepEqual(messages, []);
      yield* localHour(8);
      yield* run;
      yield* run;
      assert.deepEqual(
        messages.map(({ topic }) => topic),
        ["approvals", "resets"],
      );
      assert.equal(messages[1]?.title, "Codex limit has reset!");

      for (let i = 0; i < 3; i++) {
        yield* ask();
        yield* run;
      }

      yield* reset("one", 4);
      yield* reset("two", 4);
      yield* run;
      assert.equal(messages.at(-1)?.title, "Your limits have reset");
      yield* reset("three", 1);
      yield* run;
      yield* reset("four", 0);
      yield* run;
      assert.deepEqual(
        messages.map(({ topic }) => topic),
        ["approvals", "resets", "approvals", "approvals", "resets", "resets"],
      );
    }).pipe(Effect.provide(services)),
  ),
);

test(
  "Apple can retire only the registration that was sent",
  liveEffect(() =>
    Effect.gen(function* () {
      const { sql, ask } = yield* setup;
      yield* ask();
      yield* sendNotifications(() => Effect.succeed("gone"));
      assert.deepEqual(yield* sql`select device_id from mobile_notifications`, []);
      assert.equal(
        (yield* sql`select device_id from dashboard_sessions where device_id is not null`).length,
        1,
      );
    }).pipe(Effect.provide(services)),
  ),
);

test(
  "editing a covered request while another one notifies does not repeat it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { sql, ask, run, messages } = yield* setup;
      const first = yield* ask();
      yield* run;
      yield* sql`update approval_requests set requested_at=now() where id=${first}`;
      yield* ask();
      yield* run;
      yield* sql`update approval_requests set requested_at=now()-interval '3 minutes' where id=${first}`;
      yield* run;
      assert.equal(messages.length, 2);
    }).pipe(Effect.provide(services)),
  ),
);

test(
  "a rejection delays the next attempt without spending a notification",
  liveEffect(() =>
    Effect.gen(function* () {
      const { ask, run, messages } = yield* setup;
      const clock = yield* TestClock.make();
      const start = yield* Clock.currentTimeMillis;
      yield* ask();
      yield* sendNotifications(() => Effect.succeed("failed"));
      yield* run;
      assert.equal(messages.length, 0);
      yield* clock.setTime(start + 20 * 60_000);
      yield* run.pipe(Effect.provideService(Clock.Clock, clock));
      yield* ask();
      yield* run;
      yield* ask();
      yield* run;
      assert.equal(messages.length, 3);
    }).pipe(Effect.provide(services)),
  ),
);

test(
  "a slow approval cannot push a reset past the start of quiet hours",
  liveEffect(() =>
    Effect.gen(function* () {
      const { ask, reset, localHour } = yield* setup;
      const clock = yield* TestClock.make();
      const start = yield* Clock.currentTimeMillis;
      yield* clock.setTime(start);
      yield* localHour(20);
      yield* ask();
      yield* reset("week", 6);
      const topics: string[] = [];
      yield* sendNotifications((_, message) => {
        topics.push(message.topic);

        return clock.setTime(start + 3_600_000).pipe(Effect.as("accepted" as const));
      }).pipe(Effect.provideService(Clock.Clock, clock));
      assert.deepEqual(topics, ["approvals"]);
    }).pipe(Effect.provide(services)),
  ),
);

test(
  "Apple can hold a push only until the earliest of an hour, quiet hours and the item's expiry",
  liveEffect(() =>
    Effect.gen(function* () {
      const { sql, ask, reset, localHour } = yield* setup;
      const clock = yield* TestClock.make();

      const start = DateTime.setPartsUtc(DateTime.add(yield* DateTime.now, { hours: 1 }), {
        minute: 30,
        second: 0,
        millisecond: 0,
      });

      const second = start.epochMilliseconds / 1000;
      yield* clock.setTime(start.epochMilliseconds);
      yield* sql`update dashboard_sessions set expires_at=${DateTime.formatIso(DateTime.add(start, { hours: 3 }))}`;
      const expirations: number[] = [];
      const identifiers: string[] = [];

      const send = sendNotifications((_, _message, delivery) =>
        Effect.sync(() => {
          expirations.push(delivery.expiration);
          identifiers.push(delivery.collapseId);

          return "accepted" as const;
        }),
      ).pipe(Effect.provideService(Clock.Clock, clock));

      const request = Effect.fnUntraced(function* (minutes: number) {
        const id = yield* ask();
        yield* sql`update approval_requests set expires_at=${DateTime.formatIso(DateTime.add(start, { minutes }))} where id=${id}`;
      });

      yield* request(90);
      yield* send;
      yield* request(15);
      yield* send;
      yield* localHour(20, start);
      yield* request(90);
      yield* reset("week", 23, DateTime.subtract(start, { minutes: 55 }));
      yield* send;
      assert.deepEqual(expirations, [second + 3600, second + 900, second + 1800, second + 300]);
      assert.equal(new Set(identifiers).size, 4);
    }).pipe(Effect.provide(services)),
  ),
);

test(
  "an open review stops suppressing the phone after ten minutes",
  liveEffect(() =>
    Effect.gen(function* () {
      const { sql, owner, ask, run, messages } = yield* setup;
      const reviews = yield* OpenReviews;
      const id = yield* ask("DeleteProject", 9);
      yield* reviews.watch(owner, id);
      yield* run;
      assert.equal(messages.length, 0);
      yield* sql`update approval_requests set requested_at=now()-interval '10 minutes' where id=${id}`;
      yield* run;
      yield* run;
      assert.equal(messages.length, 1);
    }).pipe(Effect.provide(services)),
  ),
);

test(
  "a broken registration doesn't block delivery to a different device",
  liveEffect(() =>
    Effect.gen(function* () {
      const { sql, owner, ask, run, messages } = yield* setup;
      const id = randomUUID();
      yield* sql`insert into dashboard_sessions(token_hash,user_id,device_id,device_label,created_at,expires_at,notification_consent)
        select 'mobile-read:other',${owner},${id},'Other',created_at,expires_at,true from dashboard_sessions where token_hash='mobile-read:example'`;
      yield* sql`insert into mobile_notifications(device_id,destination,time_zone,approvals_since)
        values(${id},'not JSON','UTC',now()-interval '1 day')`;
      yield* ask();
      yield* run;
      assert.equal(messages.length, 1);
    }).pipe(Effect.provide(services)),
  ),
);

test(
  "disconnecting after a claim prevents the hub from starting delivery",
  liveEffect(() =>
    Effect.gen(function* () {
      const { sql, ask, run, messages } = yield* setup;
      yield* ask();
      yield* sql`create function disconnect_phone() returns trigger language plpgsql as $$
        begin
          delete from dashboard_sessions where device_id = new.device_id;
          return null;
        end
      $$`;
      yield* sql`create trigger disconnect_phone after update of sent on mobile_notifications
        for each row execute function disconnect_phone()`;
      yield* run;
      assert.deepEqual(yield* sql`select device_id from mobile_notifications`, []);
      assert.deepEqual(messages, []);
    }).pipe(Effect.provide(services)),
  ),
);

test(
  "the claim is durable and the registration stays locked while handing off to Apple",
  liveEffect(() =>
    Effect.gen(function* () {
      const { sql, ask } = yield* setup;
      yield* ask();
      const started = yield* Deferred.make<void>();
      const finish = yield* Deferred.make<"accepted">();

      const sending = yield* sendNotifications(() =>
        Deferred.succeed(started, undefined).pipe(Effect.andThen(Deferred.await(finish))),
      ).pipe(Effect.forkScoped);

      yield* Deferred.await(started).pipe(Effect.timeout("5 seconds"));
      assert.equal(
        (yield* sql`select 1 from mobile_notifications where sent is not null`).length,
        1,
      );
      assert.deepEqual(yield* sql`select 1 from mobile_notifications for update skip locked`, []);
      yield* Deferred.succeed(finish, "accepted");
      yield* Fiber.join(sending);
      assert.equal(
        (yield* sql`select 1 from mobile_notifications for update skip locked`).length,
        1,
      );
    }).pipe(Effect.scoped, Effect.provide(services)),
  ),
);

test(
  "a sign-in that expires while a claim waits for a lock cannot start a send",
  liveEffect(() =>
    Effect.gen(function* () {
      const { sql, ask, run, messages } = yield* setup;
      const clock = yield* TestClock.make();
      const start = yield* Clock.currentTimeMillis;
      yield* clock.setTime(start);
      yield* ask();
      yield* sql`update dashboard_sessions set expires_at=${DateTime.formatIso(DateTime.add(yield* DateTime.now, { minutes: 1 }))}`;

      yield* overlapWrites(
        sql`update mobile_notifications set revision=revision`,
        run.pipe(Effect.provideService(Clock.Clock, clock)),
        clock.setTime(start + 120_000),
      );

      assert.deepEqual(messages, []);
    }).pipe(Effect.provide(services)),
  ),
);

for (const { previous, expected } of [
  { previous: "both topics", expected: ["approvals", "resets"] },
  { previous: "only approvals", expected: ["approvals"] },
  { previous: "only resets", expected: ["resets"] },
  { previous: "another owner", expected: [] },
] as const) {
  test(
    `reconnecting before morning with ${previous} delivers only reminders that stayed enabled`,
    liveEffect(() =>
      Effect.gen(function* () {
        const { sql, owner, destination, localHour, ask, run, reset, messages } = yield* setup;
        yield* localHour(7);
        yield* ask();
        yield* reset("week", 6);
        yield* run;
        assert.deepEqual(messages, []);

        if (previous === "another owner") {
          const other = randomUUID();
          yield* sql`insert into users(id,email,display_name,role,created_at)
            values (${other},'other@example.test','Other','user',now())`;
          yield* sql`update dashboard_sessions set user_id=${other}`;
        } else if (previous === "only approvals") {
          yield* sql`update mobile_notifications set resets_since=null`;
        } else if (previous === "only resets") {
          yield* sql`update mobile_notifications set approvals_since=null`;
        }

        const origin = "https://pond.example";
        const token = randomBytes(32).toString("base64url");
        const route = randomUUID();
        yield* sql`insert into dashboard_sessions(token_hash,user_id,device_id,device_label,created_at,expires_at,notification_consent)
          select ${mobileSessionHash(origin, token)},${owner},gen_random_uuid(),'Phone',created_at,expires_at,true
          from dashboard_sessions where token_hash='mobile-read:example'`;

        const request = new Request(origin + "/mobile/v1/notifications", {
          method: "POST",
          headers: {
            host: "pond.example",
            "x-forwarded-proto": "https",
            authorization: "Bearer " + token,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            ...destination,
            route,
            approvals: true,
            resets: true,
            timeZone: "UTC",
          }),
        });

        const response = yield* subscription.pipe(
          Effect.provideService(
            HttpServerRequest.HttpServerRequest,
            HttpServerRequest.fromWeb(request),
          ),
          Effect.provideService(PhonePush, { send: () => Effect.succeed("accepted" as const) }),
        );

        assert.equal(response.status, 204);
        yield* sql`delete from dashboard_sessions where token_hash='mobile-read:example'`;
        yield* localHour(8);

        const morning = sendNotifications((target, message) =>
          Effect.sync(() => {
            assert.equal(target.route, route);
            messages.push(message);

            return "accepted" as const;
          }),
        );

        yield* morning;
        yield* morning;
        assert.deepEqual(
          messages.map(({ topic }) => topic),
          [...expected],
        );
      }).pipe(Effect.provide(services)),
    ),
  );
}
