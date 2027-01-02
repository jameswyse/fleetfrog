import { randomBytes } from "node:crypto";

import { Context, DateTime, Effect, Layer, Option, Queue, Schema, Stream } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { DiskUse } from "@fleetfrog/protocol/domain/diskUse";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { installationWithMachine } from "../client/testInstallation.ts";
import { TestDatabase } from "../persistence/testDatabase.ts";
import { clear, describeDay } from "./alertAnswer.ts";
import { Alerts } from "./alerts.ts";
import { testAnswer } from "./testAlerts.ts";

const admin = { role: "admin", signedIn: true } as const;

const everything = { conditions: [], machines: [], including: null, limit: 50 } as const;

const usedDisk = (freeBytes: number) => ({
  name: "/",
  holdsHome: true,
  totalBytes: 500e9,
  freeBytes,
  purgeableBytes: 0,
});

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
  "people who aren't admins see no alerts, and a hub without sign-in shows only those about machines and the database",
  liveEffect(() =>
    Effect.gen(function* () {
      const alerts = yield* startAlerts;

      yield* alerts.settle([
        testAnswer("fly"),
        testAnswer("bucket", { condition: "backup-failed" }),
        testAnswer("key", { condition: "tailscale-key-expired" }),
        testAnswer("atlas", { condition: "server-offline" }),
        testAnswer("database", { condition: "database-indexes-out-of-date" }),
      ]);

      assert.equal((yield* alerts.current(admin)).length, 5);
      assert.deepEqual(yield* alerts.current({ role: "user", signedIn: true }), []);
      assert.deepEqual(
        (yield* alerts.current({ role: "admin", signedIn: false }))
          .map(({ title }) => title)
          .toSorted(),
        ["atlas isn't working", "database isn't working"],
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

test(
  "a nearly full disk is measured again, and its alert then says what grew",
  liveEffect(() =>
    Effect.gen(function* () {
      const { agent, agents, alerts, asMachine, checkAlerts, feed, machineId, sql } =
        yield* installationWithMachine;

      const now = yield* DateTime.now;

      const measured = (daysAgo: number, freeBytes: number, containerBytes: number): DiskUse => ({
        measuredAt: DateTime.subtract(now, { days: daysAgo }),
        disk: usedDisk(freeBytes),
        sharesBlocks: false,
        groups: [{ kind: "containers", bytes: containerBytes, incomplete: false, parts: [] }],
        checkouts: [],
      });

      yield* sql`insert into disk_use ${sql.insert({
        machine_id: machineId,
        measurement_json: yield* Schema.encodeEffect(Schema.fromJsonString(DiskUse))(
          measured(3, 100e9, 20e9),
        ),
      })}`;

      const commands = yield* agents.connect({
        machineId,
        capabilities: {
          allowedTiers: [],
          policyReadable: true,
          updatesItself: false,
          measuresDiskUse: true,
        },
      });

      const requests = yield* commands.pipe(
        Stream.filter((command) => command._tag === "MeasureDiskUse"),
        Stream.toQueue({ capacity: "unbounded" }),
      );

      yield* agent.ReportUsage(
        {
          usage: {
            cpuUsedShare: null,
            memoryUsedBytes: null,
            loadAverage: [0, 0, 0],
            sampledAt: now,
            disks: [usedDisk(30e9)],
          },
        },
        asMachine,
      );
      yield* feed.invalidate;

      yield* alerts.settle([
        testAnswer(`${machineId}//`, {
          condition: "disk-nearly-full",
          machineId,
          since: DateTime.subtract(now, { minutes: 5 }),
        }),
      ]);

      const space = "Root is 94% full, 30 GB free";
      assert.match(yield* checkAlerts(), [{ detail: space }]);

      const { requestId } = yield* Queue.take(requests);
      yield* agent.ReportDiskUse(
        { requestId, result: { _tag: "Measured", use: measured(0, 30e9, 80e9) } },
        asMachine,
      );

      const since = describeDay(DateTime.subtract(now, { days: 3 }));
      assert.match(yield* checkAlerts(), [
        { detail: `${space}. Containers grew 60 GB since ${since}` },
      ]);
      assert.equal(yield* Queue.size(requests), 0);
    }),
  ),
);

test(
  "a dismissed alert leaves the current ones until it's restored or ends, and coming back starts a new one",
  liveEffect(() =>
    Effect.gen(function* () {
      const recorded: Array<unknown> = [];
      const record = (event: unknown) => Effect.sync(() => void recorded.push(event));
      const before = yield* startAlerts;
      yield* before.settle([testAnswer("fly"), testAnswer("boat")]);
      const id = (yield* before.current(admin)).find(({ title }) => title.startsWith("fly"))?.id;
      assert(id);

      yield* before.dismiss({ ...admin, role: "user" }, { id, dismissed: true }, record);
      assert.deepEqual(recorded, []);

      yield* before.dismiss(admin, { id, dismissed: true }, record);
      yield* before.dismiss(admin, { id, dismissed: true }, record);
      const title = "fly isn't working";
      assert.deepEqual(recorded, [{ _tag: "AlertDismissalChanged", title, dismissed: true }]);

      const after = yield* startAlerts;
      yield* after.settle([testAnswer("fly", { detail: "Refused" }), testAnswer("boat")]);
      assert.deepEqual(
        (yield* after.current(admin)).map((alert) => alert.title),
        ["boat isn't working"],
      );
      assert.equal((yield* after.withDismissed(admin)).length, 2);

      yield* after.dismiss(admin, { id, dismissed: false }, record);
      assert.equal((yield* after.current(admin)).length, 2);

      yield* after.dismiss(admin, { id, dismissed: true }, record);
      yield* after.settle([]);
      yield* after.settle([testAnswer("fly")]);
      const [again] = yield* after.current(admin);
      assert.equal(again?.title, title);
      assert.notEqual(again?.id, id);
    }).pipe(Effect.provide(TestDatabase)),
  ),
);

test(
  "a dismissal goes by what's stored, even when the list in memory is out of date",
  liveEffect(() =>
    Effect.gen(function* () {
      const recorded: Array<unknown> = [];
      const record = (event: unknown) => Effect.sync(() => void recorded.push(event));
      const first = yield* startAlerts;
      yield* first.settle([testAnswer("fly")]);
      const [alert] = yield* first.current(admin);
      assert(alert);

      const behind = yield* startAlerts;
      yield* first.dismiss(admin, { id: alert.id, dismissed: true }, record);
      yield* behind.dismiss(admin, { id: alert.id, dismissed: true }, record);
      assert.equal(recorded.length, 1);
      assert.deepEqual(yield* behind.current(admin), []);
    }).pipe(Effect.provide(TestDatabase)),
  ),
);

test(
  "turning an alert off ends it and keeps it from starting until it's turned on, here or everywhere",
  liveEffect(() =>
    Effect.gen(function* () {
      const recorded: Array<unknown> = [];
      const record = (event: unknown) => Effect.sync(() => void recorded.push(event));
      const condition = "integration-not-working";
      const answers = [testAnswer("fly"), testAnswer("boat")];
      const alerts = yield* startAlerts;
      yield* alerts.settle(answers);

      const titles = Effect.map(alerts.current(admin), (active) =>
        active.map(({ title }) => title),
      );

      const fly = { condition, subject: "fly" } as const;
      assert.deepEqual(yield* alerts.turn(admin, { ...fly, on: false }, record), { known: true });
      yield* alerts.turn(admin, { ...fly, on: false }, record);
      assert.deepEqual(yield* titles, ["boat isn't working"]);
      assert.match(yield* alerts.past(admin, everything), {
        alerts: [{ title: "fly isn't working", endedBecause: "turnedOff" }],
      });

      const restarted = yield* startAlerts;
      yield* restarted.settle(answers);
      assert.equal((yield* restarted.current(admin)).length, 1);

      yield* alerts.turn(admin, { condition, on: false }, record);
      yield* alerts.settle(answers);
      assert.deepEqual(yield* titles, []);

      yield* alerts.turn(admin, { condition, on: true }, record);
      yield* alerts.settle(answers);
      assert.deepEqual(yield* titles, ["boat isn't working"]);
      assert.deepEqual((yield* alerts.state(admin)).turnedOff, [
        { ...fly, title: "fly isn't working", machineId: null },
      ]);

      yield* alerts.turn(admin, { ...fly, on: true }, record);
      assert.deepEqual(yield* alerts.turn(admin, { ...fly, on: true }, record), { known: false });
      yield* alerts.settle(answers);
      assert.equal((yield* titles).length, 2);

      const title = "fly isn't working";
      assert.deepEqual(
        recorded,
        [
          { title, on: false },
          { title: null, on: false },
          { title: null, on: true },
          { title, on: true },
        ].map((event) => ({ _tag: "AlertSwitched", condition, place: null, ...event })),
      );
    }).pipe(Effect.provide(TestDatabase)),
  ),
);

test(
  "only alerts the hub has seen and the reader can see are turned off",
  liveEffect(() =>
    Effect.gen(function* () {
      const recorded: Array<unknown> = [];
      const record = (event: unknown) => Effect.sync(() => void recorded.push(event));
      const alerts = yield* startAlerts;
      yield* alerts.settle([
        testAnswer("fly"),
        testAnswer("gone", { condition: "server-offline" }),
      ]);
      const condition = "integration-not-working";

      for (const [reader, change] of [
        [admin, { condition, subject: "mill" }],
        [admin, { condition: "server-offline", subject: "gone" }],
        [
          { role: "user", signedIn: true },
          { condition, subject: "fly" },
        ],
        [{ role: "admin", signedIn: false }, { condition }],
      ] as const) {
        assert.deepEqual(yield* alerts.turn(reader, { ...change, on: false }, record), {
          known: false,
        });
      }

      assert.deepEqual(recorded, []);
      assert.equal((yield* alerts.current(admin)).length, 2);
    }).pipe(Effect.provide(TestDatabase)),
  ),
);

test(
  "past alerts come newest first, a page at a time, as far back as the one that was asked for",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const alerts = yield* startAlerts;
      const names = ["fly", "boat", "exe"];
      yield* alerts.settle(names.map((name) => testAnswer(name)));
      yield* alerts.settle([]);

      for (const [index, name] of names.entries()) {
        yield* sql`update alerts set started_at='2026-09-01', ended_at=${`2026-09-0${index + 2}`}
          where subject=${name}`;
      }

      const latest = yield* alerts.past(admin, { ...everything, limit: 1 });
      assert.match(latest, {
        alerts: [{ title: "exe isn't working", endedBecause: "removed", fixPath: "/settings" }],
        hasMore: true,
      });

      const { alerts: all, hasMore } = yield* alerts.past(admin, everything);
      assert.deepEqual([all.length, hasMore], [3, false]);

      const first = all[0];
      assert(first);
      assert.deepEqual(yield* alerts.past(admin, { ...everything, before: first.id }), {
        alerts: all.slice(1),
        hasMore: false,
      });
      yield* sql`update alerts set ended_at='2026-09-04'`;
      const tied = yield* alerts.past(admin, everything);
      const boundary = tied.alerts[0];
      assert(boundary);
      assert.deepEqual(
        (yield* alerts.past(admin, { ...everything, before: boundary.id })).alerts,
        tied.alerts.slice(1),
      );

      const oldest = tied.alerts[2];
      assert(oldest);
      assert.equal(oldest.path, `/alerts?alert=${oldest.id}`);
      const reaching = yield* alerts.past(admin, { ...everything, limit: 1, including: oldest.id });
      assert.equal(reaching.alerts.at(-1)?.id, oldest.id);

      const filtered = yield* alerts.past(admin, { ...everything, conditions: ["backup-failed"] });
      assert.deepEqual(filtered.alerts, []);
      assert.deepEqual((yield* alerts.past({ ...admin, role: "user" }, everything)).alerts, []);
      assert.deepEqual((yield* alerts.past({ ...admin, signedIn: false }, everything)).alerts, []);
    }).pipe(Effect.provide(TestDatabase)),
  ),
);
