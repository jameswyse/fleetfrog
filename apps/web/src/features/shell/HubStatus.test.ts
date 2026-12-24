import { DateTime, Effect } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { fleet, machine } from "../fleet/testFleet.ts";
import { HubStatus } from "./HubStatus.ts";

import type { Fleet, Machine } from "@fleetfrog/protocol/domain/fleet";

const start = DateTime.makeUnsafe(0);

const named = (index: number, name: string, changes: Partial<Machine> = {}): Machine => ({
  ...machine,
  info: { ...machine.info, agentVersion: fleet.hubVersion },
  id: MachineId.make(`aaaaaaaa-0000-4000-8000-00000000000${index}`),
  customName: name,
  ...changes,
});

const outdated = { info: machine.info };

const seenAtStart = { connection: { _tag: "Offline", lastSeenAt: start } } as const;

const nearlyFull = {
  usage: {
    cpuUsedShare: null,
    memoryUsedBytes: null,
    loadAverage: [0, 0, 0],
    sampledAt: start,
    disks: [
      {
        name: "/",
        holdsHome: true,
        totalBytes: 100_000_000_000,
        freeBytes: 4_000_000_000,
        purgeableBytes: 0,
      },
    ],
  },
} as const;

const status = (shown: Partial<Fleet>) =>
  HtmlPlay.make(HubStatus, { status: "Live", stale: null, fleet: { ...fleet, ...shown } });

const button = (name: string) => HtmlLocator.role("button", { name });
const link = (name: RegExp) => HtmlLocator.role("link", { name });

const nothing = "Connected";

test(
  "a server is reported five minutes after it was last seen, and a laptop or an unlabelled machine never is",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* status({
        machines: [
          named(1, "Atlas", { ...seenAtStart, purpose: "server" }),
          named(2, "Laptop", { ...seenAtStart, purpose: "development" }),
          named(3, "Unlabelled", seenAtStart),
          named(4, "New", {
            connection: { _tag: "Offline", lastSeenAt: null },
            purpose: "storage",
          }),
        ],
      });

      yield* TestClock.adjust("285 seconds");
      yield* play.expect(button(nothing)).toExist();

      yield* TestClock.adjust("15 seconds");
      yield* play.click(button("Server offline"));
      yield* play.expect(HtmlLocator.role("listitem")).toHaveCount(1);
      assert.equal(
        play.root.get(link(/^Atlas/)).attrs?.href,
        "/fleet/aaaaaaaa-0000-4000-8000-000000000001",
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the most serious problem names the button and heads the list, and each notice leads to its machine",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* status({
        newerVersion: "1.2.0",
        failedBackup: { at: start, reason: "The bucket is full." },
        machines: [
          named(1, "Behind", outdated),
          named(2, "Failed", {
            ...outdated,
            update: { _tag: "Failed", version: "1.1.0", message: "No space left." },
          }),
          named(3, "Full", nearlyFull),
        ],
      });

      yield* play.click(button("Disk nearly full, and 4 more"));
      yield* play
        .expect(HtmlLocator.role("list"))
        .toHaveText(/Full.*The bucket is full\..*Failed.*FleetFrog 1\.2\.0.*Behind/u);
      assert.equal(
        play.root.get(link(/^Failed/)).attrs?.href,
        "/fleet/aaaaaaaa-0000-4000-8000-000000000002?tab=settings",
      );
      assert.equal(play.root.get(link(/^The last backup failed/)).attrs?.href, "/settings/backups");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an outdated agent the hub can't update isn't reported",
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
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a GitHub token that stopped working is reported with the way to replace it",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* status({ machines: [], githubTokenRejected: true });

      yield* play.click(button("GitHub token not accepted"));
      assert.equal(play.root.get(link(/token/)).attrs?.href, "/settings/github");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
