import { randomBytes } from "node:crypto";

import { Context, DateTime, Effect, Layer, Option, Stream } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { installationWithMachine } from "../client/testInstallation.ts";
import { TestDatabase } from "../persistence/testDatabase.ts";
import { clear } from "./alertAnswer.ts";
import { Alerts } from "./alerts.ts";
import { testAnswer } from "./testAlerts.ts";

const admin = { role: "admin", signedIn: true } as const;

const startAlerts = Layer.build(Layer.fresh(Alerts.layer)).pipe(
  Effect.map((context) => Context.get(context, Alerts)),
);

test(
  "a restart keeps each open alert's ID and start, and updates its wording",
  liveEffect(() =>
    Effect.gen(function* () {
      const since = DateTime.makeUnsafe("2026-09-01T00:00:00Z");
      const before = yield* startAlerts;
      yield* before.settle([testAnswer("fly", { since })]);
      const [first] = yield* before.current(admin);
      assert(first);

      const after = yield* startAlerts;
      assert.deepEqual(yield* after.current(admin), [first]);
      yield* after.settle([testAnswer("fly", { detail: "Refused" })]);
      assert.deepEqual(yield* after.current(admin), [{ ...first, detail: "Refused" }]);
    }).pipe(Effect.provide(TestDatabase)),
  ),
);

test(
  "a subject with a very long path starts one alert",
  liveEffect(() =>
    Effect.gen(function* () {
      const alerts = yield* startAlerts;
      const path = randomBytes(2048).toString("hex");
      yield* alerts.settle([testAnswer(path, { title: "Disk nearly full" })]);
      yield* alerts.settle([testAnswer(path, { title: "Disk nearly full" })]);
      assert.equal((yield* alerts.current(admin)).length, 1);
    }).pipe(Effect.provide(TestDatabase)),
  ),
);

test(
  "critical alerts come first, then the newest",
  liveEffect(() =>
    Effect.gen(function* () {
      const alerts = yield* startAlerts;
      const since = (day: number) => DateTime.makeUnsafe(`2026-09-0${day}T00:00:00Z`);

      yield* alerts.settle([
        testAnswer("a warning", { condition: "server-offline", since: since(4) }),
        testAnswer("the oldest", { since: since(1) }),
        testAnswer("the newest", { since: since(3) }),
      ]);

      assert.deepEqual(
        (yield* alerts.current(admin)).map(({ title }) => title),
        ["the newest isn't working", "the oldest isn't working", "a warning isn't working"],
      );
    }).pipe(Effect.provide(TestDatabase)),
  ),
);

test(
  "an ended alert is kept with why it ended until it's a year old, and a new failure starts another",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const alerts = yield* startAlerts;
      const fly = { condition: "integration-not-working", subject: "fly" } as const;

      yield* alerts.settle([testAnswer("fly"), testAnswer("boat")]);
      yield* alerts.settle([clear(fly)]);
      assert.deepEqual(yield* alerts.current(admin), []);

      const ended = sql`select subject,ended_because from alerts
        where ended_at is not null order by subject`;

      assert.deepEqual(yield* ended, [
        { subject: "boat", ended_because: "removed" },
        { subject: "fly", ended_because: "cleared" },
      ]);

      yield* alerts.settle([testAnswer("fly")]);
      assert.equal((yield* alerts.current(admin)).length, 1);

      yield* alerts.prune(DateTime.makeUnsafe(0));
      assert.equal((yield* ended).length, 2);
      yield* alerts.prune(DateTime.add(yield* DateTime.now, { minutes: 1 }));
      assert.deepEqual(yield* ended, []);
      assert.equal((yield* alerts.current(admin)).length, 1);
    }).pipe(Effect.provide(TestDatabase)),
  ),
);

test(
  "people who aren't admins see no alerts, and a hub without sign-in shows only the machines' own",
  liveEffect(() =>
    Effect.gen(function* () {
      const alerts = yield* startAlerts;

      yield* alerts.settle([
        testAnswer("fly"),
        testAnswer("bucket", { condition: "backup-failed" }),
        testAnswer("key", { condition: "tailscale-key-expired" }),
        testAnswer("atlas", { condition: "server-offline" }),
      ]);

      assert.equal((yield* alerts.current(admin)).length, 4);
      assert.deepEqual(yield* alerts.current({ role: "user", signedIn: true }), []);
      assert.deepEqual(
        (yield* alerts.current({ role: "admin", signedIn: false })).map(({ title }) => title),
        ["atlas isn't working"],
      );
    }).pipe(Effect.provide(TestDatabase)),
  ),
);

test(
  "a machine's alert reaches an open dashboard, and ends when the machine is removed",
  liveEffect(() =>
    Effect.gen(function* () {
      const { alerts, checkAlerts, dashboard, feed, machineId, machines, signIn } =
        yield* installationWithMachine;

      const headers = { cookie: yield* signIn("owner") };

      yield* alerts.settle([
        testAnswer(machineId, { condition: "tailscale-key-expired", machineId }),
      ]);

      const watched = dashboard.WatchAlerts(undefined, { headers });

      assert.match(yield* watched.pipe(Stream.runHead, Effect.map(Option.getOrThrow)), [
        { machineId, condition: "tailscale-key-expired" },
      ]);

      yield* machines.remove(machineId);
      yield* feed.invalidate;
      assert.deepEqual(yield* checkAlerts(), []);
    }),
  ),
);
