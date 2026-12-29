import { DateTime, Effect, Layer, Predicate, Queue, Stream, SubscriptionRef } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { Hub } from "#/rpc/Hub.ts";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { LiveAlerts } from "../alerts/liveAlerts.ts";
import { testAlert } from "../alerts/testAlerts.ts";
import { controlledHub, fleet, machine } from "../fleet/testFleet.ts";
import { HubStatus } from "./HubStatus.ts";

import type { ActiveAlert } from "@fleetfrog/protocol/domain/alert";
import type { Fleet, Machine } from "@fleetfrog/protocol/domain/fleet";

const start = DateTime.makeUnsafe(0);

const reporting = (alerts: Stream.Stream<ReadonlyArray<ActiveAlert>>) =>
  Layer.mergeAll(
    TestHost.layer(),
    Layer.mock(Hub, {}),
    LiveAlerts.toLayer(() => alerts),
  );

const quiet = reporting(Stream.make([]));

const named = (index: number, name: string, changes: Partial<Machine> = {}): Machine => ({
  ...machine,
  info: { ...machine.info, agentVersion: fleet.hubVersion },
  id: MachineId.make(`aaaaaaaa-0000-4000-8000-00000000000${index}`),
  customName: name,
  ...changes,
});

const outdated = { info: machine.info };

const seenAtStart = { connection: { _tag: "Offline", lastSeenAt: start } } as const;

const status = (shown: Partial<Fleet>) =>
  HtmlPlay.make(HubStatus, {
    status: "Live",
    stale: null,
    fleet: { ...fleet, ...shown },
    admin: true,
  }).pipe(Effect.tap(TestHost.settle));

const button = (name: string) => HtmlLocator.role("button", { name });
const link = (name: RegExp) => HtmlLocator.role("link", { name });

const nothing = "Connected";

const failedUpdate = {
  _tag: "Failed",
  version: "1.1.0",
  failures: 1,
  message: "No space left.",
  at: start,
} as const;

test(
  "the header counts the alerts that aren't dismissed, and the menu leads to each on the Alerts page",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* status({
        newerVersion: "1.2.0",
        machines: [named(1, "Behind", outdated)],
      });

      yield* play.click(button("2 alerts"));
      yield* play
        .expect(HtmlLocator.role("list"))
        .toHaveText(/Disk nearly full on nas.*Atlas is offline.*FleetFrog 1\.2\.0.*Behind/u);
      assert.equal(play.root.get(link(/^Disk nearly full/)).attrs?.href, "/alerts?alert=1");
      assert.equal(play.root.get(link(/^Atlas is offline/)).attrs?.href, "/alerts?alert=2");
      assert.equal(play.root.get(link(/^All alerts/)).attrs?.href, "/alerts");
    }).pipe(
      Effect.provide(
        reporting(
          Stream.make([
            testAlert(1, { title: "Disk nearly full on nas" }),
            testAlert(2, {
              condition: "server-offline",
              level: "warning",
              title: "Atlas is offline",
            }),
            testAlert(3, { title: "Backup failed", dismissed: true }),
          ]),
        ),
      ),
    ),
  ),
);

test(
  "an alert appears and goes as the hub reports it, and the header waits for the first report",
  testEffect(() =>
    Effect.gen(function* () {
      const reported = yield* SubscriptionRef.make<ReadonlyArray<ActiveAlert> | null>(null);

      const reports = SubscriptionRef.changes(reported).pipe(Stream.filter(Predicate.isNotNull));

      yield* Effect.gen(function* () {
        const play = yield* status({ machines: [] });
        yield* play.expect(button("Connecting…")).toExist();

        yield* SubscriptionRef.set(reported, [testAlert(1)]);
        yield* TestHost.settle;
        yield* play.expect(button("1 alert")).toExist();

        yield* SubscriptionRef.set(reported, []);
        yield* TestHost.settle;
        assert(play.root.query(button(nothing)));
      }).pipe(Effect.provide(reporting(reports)));
    }),
  ),
);

test(
  "an outdated agent the hub can't update isn't offered an update",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* status({
        machines: [
          named(1, "Built from source", {
            ...outdated,
            connection: {
              _tag: "Online",
              since: start,
              capabilities: {
                allowedTiers: ["update"],
                policyReadable: true,
                updatesItself: false,
              },
            },
          }),
          named(2, "Asleep", { ...outdated, ...seenAtStart }),
        ],
      });

      yield* play.click(button(nothing));
      yield* play.expect(HtmlLocator.role("dialog", { name: nothing })).toExist();
      assert.equal(play.root.query(HtmlLocator.role("listitem")), undefined);
    }).pipe(Effect.provide(quiet)),
  ),
);

test(
  "agents FleetFrog updates by itself aren't offered an update",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* status({
        automation: { ...fleet.automation, updateAgents: true },
        machines: [named(1, "Waiting", outdated)],
      });

      assert(play.root.query(button(nothing)));
    }).pipe(Effect.provide(quiet)),
  ),
);

test(
  "a fleet update skips machines that failed on this version and includes them on later releases",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, sent, alerts } = yield* controlledHub;
      const atlas = named(1, "Atlas", outdated);
      const failed = named(2, "Beacon", { ...outdated, update: failedUpdate });

      const earlier = named(4, "Cherry", {
        ...outdated,
        update: { ...failedUpdate, version: "1.0.1" },
      });

      yield* SubscriptionRef.set(alerts, [
        testAlert(1, { condition: "agent-update-failed", machineId: failed.id }),
      ]);

      yield* Effect.gen(function* () {
        const play = yield* status({
          machines: [atlas, failed, earlier, named(3, "Asleep", { ...outdated, ...seenAtStart })],
        });

        yield* play.click(button("1 alert"));
        yield* play.expect(link(/^2 agents are out of date.*Atlas and Cherry/u)).toExist();
        yield* play.click(button("Update to 1.1.0"));

        const asked = [yield* Queue.take(sent), yield* Queue.take(sent)];

        assert.deepEqual(
          new Set(asked.map(({ tag, payload }) => ({ tag, payload }))),
          new Set(
            [atlas, earlier].map(({ id }) => ({
              tag: "UpdateAgent" as const,
              payload: { machineId: id },
            })),
          ),
        );
        yield* play.expect(HtmlLocator.role("dialog")).toBeAbsent();
        assert.equal(yield* Queue.size(sent), 0);
      }).pipe(Effect.provide(hub));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
