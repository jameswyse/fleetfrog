import { DateTime, Effect, Layer, Queue } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { Hub } from "#/rpc/Hub.ts";
import { GithubOwner } from "@fleetfrog/protocol/domain/github";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { machineRepositoryTotals } from "@fleetfrog/protocol/domain/repositoryTotals";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { repository } from "../actions/testActionTargets.ts";
import { controlledHub, fleet, machine, tailscaleDevice } from "../fleet/testFleet.ts";
import { HubStatus } from "./HubStatus.ts";

import type { Fleet, Machine } from "@fleetfrog/protocol/domain/fleet";

const start = DateTime.makeUnsafe(0);

const connected = Layer.merge(TestHost.layer(), Layer.mock(Hub, {}));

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

const failedUpdate = {
  _tag: "Failed",
  version: "1.1.0",
  failures: 1,
  message: "No space left.",
  at: start,
} as const;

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
    }).pipe(Effect.provide(connected)),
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
            update: failedUpdate,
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
    }).pipe(Effect.provide(connected)),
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
    }).pipe(Effect.provide(connected)),
  ),
);

test(
  "a fleet update skips machines that failed on this version and includes them on later releases",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, sent } = yield* controlledHub;

      yield* Effect.gen(function* () {
        const atlas = named(1, "Atlas", outdated);

        const failed = named(2, "Beacon", {
          ...outdated,
          update: failedUpdate,
        });

        const earlier = named(4, "Cherry", {
          ...outdated,
          update: { ...failedUpdate, version: "1.0.1" },
        });

        const play = yield* status({
          machines: [atlas, failed, earlier, named(3, "Asleep", { ...outdated, ...seenAtStart })],
        });

        yield* play.click(button("Agent update failed, and 1 more"));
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

test(
  "a GitHub token that stopped working is reported with the way to replace it",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* status({
        machines: [],
        rejectedGithubOwners: [GithubOwner.make("orchard")],
      });

      yield* play.click(button("GitHub token not accepted"));
      assert.equal(play.root.get(link(/token/)).attrs?.href, "/settings/github");
    }).pipe(Effect.provide(connected)),
  ),
);

test(
  "a GitHub token is reported from two weeks before it expires, unless GitHub already refuses it",
  testEffect(() =>
    Effect.gen(function* () {
      const expiring = (owner: string, days: number) => ({
        owner: GithubOwner.make(owner),
        expiresAt: DateTime.add(start, { days }),
      });

      const play = yield* status({
        machines: [],
        rejectedGithubOwners: [GithubOwner.make("cellar")],
        githubTokenExpiries: [
          expiring("orchard", 14),
          expiring("barn", 15),
          expiring("cellar", 3),
          expiring("dairy", -1),
        ],
      });

      yield* play.click(button("GitHub token not accepted, and 1 more"));
      const warning = play.root.get(link(/token for orchard expires in 14 days/));
      assert.equal(warning.attrs?.href, "/settings/github");
      yield* play.expect(link(/barn|dairy/)).toBeAbsent();
    }).pipe(Effect.provide(connected)),
  ),
);

test(
  "agents FleetFrog updates by itself are reported only once one needs somebody",
  testEffect(() =>
    Effect.gen(function* () {
      const automation = { ...fleet.automation, updateAgents: true };

      const quiet = yield* status({
        automation,
        machines: [
          named(1, "Waiting", outdated),
          named(2, "Updating", {
            ...outdated,
            update: { _tag: "Updating", version: "1.1.0", failures: 0, since: start },
          }),
          named(3, "Retrying", { ...outdated, update: failedUpdate }),
          named(4, "Restarting", {
            ...outdated,
            ...seenAtStart,
            purpose: "server",
            update: { _tag: "Updating", version: "1.1.0", failures: 0, since: start },
          }),
        ],
      });

      yield* TestClock.adjust("6 minutes");
      yield* quiet.click(button(nothing));
      assert.equal(quiet.root.query(HtmlLocator.role("listitem")), undefined);

      const stopped = yield* status({
        automation,
        machines: [
          named(1, "Waiting", outdated),
          named(2, "Atlas", {
            ...outdated,
            ...seenAtStart,
            purpose: "server",
            update: { _tag: "Missing", version: "1.1.0", failures: 0 },
          }),
          named(3, "Beacon", { ...outdated, update: { ...failedUpdate, failures: 3 } }),
        ],
      });

      yield* TestClock.adjust("1 hour");
      yield* stopped.click(button("Agent hasn't come back, and 1 more"));
      yield* stopped
        .expect(link(/^Atlas/))
        .toHaveText(/hasn't come back from its update\. The others wait for it\./u);
      yield* stopped.expect(link(/^Beacon.*couldn't update/u)).toExist();
    }).pipe(Effect.provide(connected)),
  ),
);

const keyExpiring = (days: number): Partial<Machine> => ({
  tailscale: { ...tailscaleDevice, keyExpiresAt: DateTime.add(start, { days }) },
});

test(
  "a Tailscale key is reported from two weeks before it expires, and still once it has",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* status({
        machines: [
          named(1, "Atlas", keyExpiring(14)),
          named(2, "Barn", keyExpiring(15)),
          named(3, "Cellar", keyExpiring(-1)),
          named(4, "Dairy"),
        ],
      });

      yield* play.click(button("Tailscale key expired, and 1 more"));
      assert.match(play.root.get(link(/Cellar/)).attrs?.href ?? "", /0003$/);
      assert.match(play.root.get(link(/Atlas/)).attrs?.href ?? "", /0001$/);
      yield* play.expect(link(/Barn|Dairy/)).toBeAbsent();
    }).pipe(Effect.provide(connected)),
  ),
);

test(
  "an unavailable checkout appears even if the machine is online",
  testEffect(() =>
    Effect.gen(function* () {
      const online = named(1, "Atlas");

      const play = yield* status({
        machines: [online],
        repositories: [
          {
            ...repository,
            checkouts: repository.checkouts.map(({ checkout }) => ({
              machineId: online.id,
              checkout: { ...checkout, unavailable: true as const },
            })),
          },
        ],
      });

      yield* play.click(button("Checkouts unavailable"));
      assert.equal(
        play.root.get(link(/check that the agent can still read the folder/)).attrs?.href,
        `/fleet/${online.id}`,
      );
    }).pipe(Effect.provide(connected)),
  ),
);

test(
  "the fleet overview warns about an unavailable archived checkout without downloading repositories",
  testEffect(() =>
    Effect.gen(function* () {
      const repositoryTotals = machineRepositoryTotals(
        repository.checkouts.map(({ checkout }) => ({
          ...checkout,
          unavailable: true,
          placement: { _tag: "Archive", originalPath: null, archivedAt: null },
        })),
      );

      const online = named(1, "Atlas", { repositoryTotals });
      const play = yield* status({ machines: [online], repositories: [], archive: [] });
      yield* play.click(button("Checkouts unavailable"));
      assert.equal(
        play.root.get(link(/check that the agent can still read the folder/)).attrs?.href,
        `/fleet/${online.id}`,
      );
      assert.equal(repositoryTotals.total, 0);
    }).pipe(Effect.provide(connected)),
  ),
);
