import { DateTime, Effect, Queue } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { RepositoryIdentity, repositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { MachineDiskUse } from "./MachineDiskUse.ts";
import { at, controlledHub, fleet, machine, offline, takeRequest } from "./testFleet.ts";

import type { Checkout } from "@fleetfrog/protocol/domain/checkout";
import type { CheckoutDiskUse, DiskUse } from "@fleetfrog/protocol/domain/diskUse";
import type { Repository } from "@fleetfrog/protocol/domain/fleet";

const gigabyte = 1e9;

function repository(name: string): Repository {
  const identity = RepositoryIdentity.cases.Remote.make({
    host: "example.test",
    path: `orchard/${name}`,
  });

  const checkout: Checkout = {
    path: `/work/${name}`,
    identity,
    originUrl: null,
    directoryName: name,
    worktree: { _tag: "Main" },
    placement: { _tag: "Repositories" },
    status: { _tag: "Failed", message: "Not read" },
    github: null,
    scannedAt: at,
  };

  return {
    key: repositoryKey(identity),
    identity,
    name,
    label: name,
    checkouts: [{ machineId: machine.id, checkout }],
  };
}

const copy = (name: string, gigabytes: number, daysAgo: number): CheckoutDiskUse => ({
  path: `/work/${name}`,
  bytes: gigabytes * gigabyte,
  rebuildableBytes: 0,
  changedAt: DateTime.subtract(at, { days: daysAgo }),
  incomplete: false,
});

const diskUse: DiskUse = {
  measuredAt: at,
  disk: {
    name: "/",
    holdsHome: true,
    totalBytes: 500 * gigabyte,
    freeBytes: 290 * gigabyte,
    purgeableBytes: 10 * gigabyte,
  },
  sharesBlocks: false,
  groups: [
    {
      kind: "sessions",
      bytes: 20 * gigabyte,
      incomplete: false,
      parts: [{ name: "Codex", bytes: 20 * gigabyte }],
    },
    { kind: "containers", bytes: 0, incomplete: true, parts: [] },
    {
      kind: "repositories",
      bytes: 50 * gigabyte,
      incomplete: true,
      parts: [{ name: "Main copies", bytes: 50 * gigabyte }],
    },
    { kind: "trash", bytes: 0, incomplete: false, parts: [] },
  ],
  checkouts: [
    copy("removed", 90, 60),
    copy("pump", 4, 2),
    copy("jam", 46, 45),
    { ...copy("part-read", 6, 45), incomplete: true },
  ],
  largeItems: {
    items: [
      {
        path: "/work-old/pump/target",
        kind: "rebuildable",
        bytes: 23 * gigabyte,
        incomplete: false,
      },
      { path: "/var/tmp/survey", kind: "temporary", bytes: 9 * gigabyte, incomplete: true },
      { path: "/work-old/seeds.img", kind: "folder", bytes: 2 * gigabyte, incomplete: false },
    ],
  },
  localSnapshots: 3,
};

const button = (name: string) => HtmlLocator.role("button", { name });

const props = {
  machine,
  fleet: {
    ...fleet,
    repositories: [repository("jam"), repository("pump"), repository("part-read")],
  },
};

test(
  "a measurement shows what fills the disk and finds copies nobody has touched for a month",
  testEffect(() =>
    Effect.gen(function* () {
      const { sent, write, hub } = yield* controlledHub;

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(MachineDiskUse, props);
        const watching = yield* takeRequest(sent, "WatchDiskUse");

        yield* write({
          _tag: "Chunk",
          clientId: 0,
          requestId: watching.id,
          values: [{ latest: diskUse, measurement: { _tag: "Idle" } }],
        });
        yield* TestHost.settle;
        yield* play.expect(HtmlLocator.role("heading", { name: /^Breakdown for /u })).toExist();

        assert.deepEqual(
          play.root
            .all(HtmlLocator.role("listitem"))
            .slice(0, 6)
            .map((row) => Locator.textOf(row)),
          [
            "RepositoriesAt least 50 GBMain copies 50 GB",
            "Agent sessions20 GBCodex 20 GB",
            "ContainersUnknownCouldn't be read",
            "/work-old/pump/targetCan be rebuilt23 GB",
            "/var/tmp/surveyTemporary filesAt least 9 GB",
            "/work-old/seeds.img2 GB",
          ],
        );

        const link = (name: RegExp) => HtmlLocator.role("link", { name });
        yield* play.expect(link(/removed/)).toBeAbsent();
        yield* play.expect(link(/pump/)).toExist();
        yield* play.expect(Locator.text("3 working copies, 56 GB")).toExist();

        yield* play.click(button("Unchanged for a month"));
        yield* play.expect(link(/jam/)).toExist();
        yield* play.expect(link(/pump/)).toBeAbsent();
        yield* play.expect(link(/part-read/)).toBeAbsent();
        yield* play.expect(Locator.text("1 working copy, 46 GB")).toExist();

        yield* write({
          _tag: "Chunk",
          clientId: 0,
          requestId: watching.id,
          values: [{ latest: diskUse, measurement: { _tag: "Failed", message: "Try again." } }],
        });
        yield* TestHost.settle;
        yield* play.expect(Locator.text("Try again.")).toExist();
        yield* play.expect(Locator.text("Measured ")).toExist();
      }).pipe(Effect.provide(hub));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a Mac's snapshots show only when its disk is nearly full",
  testEffect(() =>
    Effect.gen(function* () {
      const { sent, write, hub } = yield* controlledHub;

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(MachineDiskUse, props);
        const watching = yield* takeRequest(sent, "WatchDiskUse");
        const snapshotsOnly = { ...diskUse, largeItems: { items: [] } };
        const title = HtmlLocator.role("heading", { name: "Other large files and folders" });

        const show = (freeBytes: number) =>
          write({
            _tag: "Chunk",
            clientId: 0,
            requestId: watching.id,
            values: [
              {
                latest: { ...snapshotsOnly, disk: { ...diskUse.disk, freeBytes } },
                measurement: { _tag: "Idle" },
              },
            ],
          }).pipe(Effect.andThen(TestHost.settle));

        yield* show(290 * gigabyte);
        yield* play.expect(HtmlLocator.role("heading", { name: /^Breakdown for /u })).toExist();
        assert(!play.root.query(title));

        yield* show(30 * gigabyte);
        yield* play.expect(title).toExist();
        assert(play.root.query(Locator.text("3 Time Machine snapshots")));
      }).pipe(Effect.provide(hub));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "someone can start the first measurement, stop it and see why one failed",
  testEffect(() =>
    Effect.gen(function* () {
      const { sent, write, hub } = yield* controlledHub;

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(MachineDiskUse, props);
        const watching = yield* takeRequest(sent, "WatchDiskUse");

        const show = (measurement: "Idle" | "Measuring" | "Failed") =>
          write({
            _tag: "Chunk",
            clientId: 0,
            requestId: watching.id,
            values: [
              {
                latest: null,
                measurement: {
                  Idle: { _tag: "Idle" as const },
                  Measuring: { _tag: "Measuring" as const, startedAt: at },
                  Failed: { _tag: "Failed" as const, message: "The machine disconnected." },
                }[measurement],
              },
            ],
          }).pipe(Effect.andThen(TestHost.settle));

        yield* show("Idle");
        yield* play.expect(HtmlLocator.role("link", { name: "Clean up" })).toExist();
        yield* play.expect(HtmlLocator.role("heading", { name: "Disk breakdown" })).toExist();
        yield* play.click(button("Measure disk"));
        const started = yield* Queue.take(sent);
        assert.deepEqual(
          [started.tag, started.payload],
          ["MeasureDiskUse", { machineId: machine.id }],
        );

        yield* show("Measuring");
        yield* play.click(button("Stop"));
        assert.equal((yield* Queue.take(sent)).tag, "StopMeasuringDiskUse");

        yield* show("Failed");
        yield* play.expect(Locator.text("The machine disconnected.")).toExist();
        yield* play.expect(button("Measure disk")).toExist();
      }).pipe(Effect.provide(hub));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "someone can stop a pending retry while the machine is offline",
  testEffect(() =>
    Effect.gen(function* () {
      const { sent, write, hub } = yield* controlledHub;

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(MachineDiskUse, { ...props, machine: offline });
        const watching = yield* takeRequest(sent, "WatchDiskUse");
        yield* write({
          _tag: "Chunk",
          clientId: 0,
          requestId: watching.id,
          values: [{ latest: null, measurement: { _tag: "Measuring", startedAt: at } }],
        });
        yield* TestHost.settle;
        assert(
          play.root.query(Locator.text("Measurement will restart when the machine reconnects.")),
        );
        yield* play.click(button("Stop"));
        const stop = yield* Queue.take(sent);
        assert.deepEqual(
          [stop.tag, stop.payload],
          ["StopMeasuringDiskUse", { machineId: offline.id }],
        );
        yield* write({
          _tag: "Chunk",
          clientId: 0,
          requestId: watching.id,
          values: [{ latest: null, measurement: { _tag: "Idle" } }],
        });
        yield* TestHost.settle;
        yield* play.expect(button("Measure disk")).toHaveAttribute("aria-disabled", "true");
      }).pipe(Effect.provide(hub));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
