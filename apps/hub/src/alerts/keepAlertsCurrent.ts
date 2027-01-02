import { DateTime, Duration, Effect, Schedule, SubscriptionRef } from "effect";

import { SandboxProvider, sandboxProviderNames } from "@fleetfrog/protocol/domain/sandbox";

import { BackupStore } from "../backups/backupStore.ts";
import { BucketBackups } from "../backups/bucketBackups.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { GithubReadings } from "../github/githubReadings.ts";
import { GithubStore } from "../github/githubStore.ts";
import { DiskUseMeasurements } from "../machines/diskUseMeasurements.ts";
import { outliveFailures } from "../persistence/repeatInBackground.ts";
import { SandboxConnections } from "../sandboxes/sandboxConnections.ts";
import { TailscaleReadings } from "../tailscale/tailscaleReadings.ts";
import { TailscaleStore } from "../tailscale/tailscaleStore.ts";
import { Alerts } from "./alerts.ts";
import { backupAnswers } from "./backupConditions.ts";
import { checkoutAnswers } from "./checkoutConditions.ts";
import { databaseAnswers, readSortingRules } from "./databaseConditions.ts";
import { integrationAnswers } from "./integrationConditions.ts";
import { machineAnswers, homeDiskLowSince } from "./machineConditions.ts";

import type { ConnectedIntegration } from "./integrationConditions.ts";

const keptFor = { days: 365 };
const longestCurrent = Duration.hours(2);

const sandboxSettings = {
  boat: { secretName: "key", path: "/settings/boat" },
  exeDev: { secretName: "token", path: "/settings/exe-dev" },
  fly: { secretName: "token", path: "/settings/fly" },
} as const satisfies Record<SandboxProvider, Pick<ConnectedIntegration, "secretName" | "path">>;

const readIntegrations = Effect.gen(function* () {
  const tailscale = yield* TailscaleStore;
  const { reading, failure } = yield* SubscriptionRef.get(yield* TailscaleReadings);
  const sandboxes = yield* SandboxConnections;

  const tailscaleConnected = (yield* SubscriptionRef.get(tailscale.connection)) !== null;

  const providers = yield* Effect.forEach(
    SandboxProvider.literals,
    Effect.fnUntraced(function* (provider) {
      const { store, readings } = sandboxes[provider];
      const connection = yield* SubscriptionRef.get(store.connection);
      const latest = yield* SubscriptionRef.get(readings);

      if (connection === null) {
        return [];
      }

      const current = latest.belongsTo(connection);

      return [
        {
          key: provider,
          name: sandboxProviderNames[provider],
          ...sandboxSettings[provider],
          hasReading: current && latest.reading !== null,
          failure: current ? latest.failure : null,
        },
      ];
    }),
  );

  const integrations: ReadonlyArray<ConnectedIntegration> = [
    ...(tailscaleConnected
      ? [
          {
            key: "tailscale" as const,
            name: "Tailscale",
            secretName: "client secret",
            path: "/settings/tailscale",
            hasReading: reading !== null,
            failure,
          },
        ]
      : []),
    ...providers.flat(),
  ];

  return { integrations, tailscaleConnected };
});

const readBackups = Effect.gen(function* () {
  const { settings, folder } = yield* BackupStore;
  const { progress, folderProgress } = yield* BucketBackups;

  return [
    ...((yield* SubscriptionRef.get(settings)) === null
      ? []
      : [{ destination: "bucket" as const, progress: yield* SubscriptionRef.get(progress) }]),
    ...((yield* SubscriptionRef.get(folder)) === null
      ? []
      : [{ destination: "folder" as const, progress: yield* SubscriptionRef.get(folderProgress) }]),
  ];
});

export const checkForAlerts = Effect.fn("checkForAlerts")(function* (hubStartedAt: DateTime.Utc) {
  const { fleet, tailscaleReadAt } = yield* FleetFeed.use((feed) => feed.withTailscaleReadAt);
  const { integrations, tailscaleConnected } = yield* readIntegrations;
  const github = yield* GithubStore;
  const connections = (yield* SubscriptionRef.get(github.connection))?.connections ?? [];
  const readings = yield* SubscriptionRef.get(yield* GithubReadings);
  const backups = yield* readBackups;
  const sortingRules = yield* readSortingRules;
  const now = yield* DateTime.now;

  const tailscaleCurrent =
    !tailscaleConnected ||
    (tailscaleReadAt !== null &&
      Duration.isLessThan(DateTime.distance(tailscaleReadAt, now), longestCurrent));

  const diskUse = yield* DiskUseMeasurements;
  const alerts = yield* Alerts;
  const open = yield* alerts.withDismissed({ role: "admin", signedIn: true });
  const lowSince = homeDiskLowSince(open, fleet);
  const diskGrowth = yield* diskUse.growthSince(lowSince);

  yield* alerts.settle([
    ...machineAnswers(fleet, { now, hubStartedAt, tailscaleCurrent, diskGrowth }),
    ...checkoutAnswers(fleet),
    ...integrationAnswers(integrations, { connections, readings }, now),
    ...backupAnswers(backups),
    ...databaseAnswers(sortingRules),
  ]);

  for (const [machineId, since] of lowSince) {
    yield* diskUse.measureSince(machineId, since);
  }
});

export const keepAlertsCurrent = Effect.gen(function* () {
  const alerts = yield* Alerts;
  const hubStartedAt = yield* DateTime.now;

  const prune = DateTime.now.pipe(
    Effect.map(DateTime.subtract(keptFor)),
    Effect.flatMap(alerts.prune),
  );

  return yield* Effect.all(
    [
      outliveFailures(checkForAlerts(hubStartedAt), "Checking for alerts").pipe(
        Effect.repeat(Schedule.spaced("10 seconds")),
      ),
      outliveFailures(prune, "Removing old alerts").pipe(Effect.repeat(Schedule.spaced("6 hours"))),
    ],
    { concurrency: "unbounded", discard: true },
  );
});
