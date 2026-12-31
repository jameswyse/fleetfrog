import { DateTime, Effect, Layer, Queue, Ref, Stream, SubscriptionRef } from "effect";
import { Router } from "effect/ui";
import { TestHost } from "effect/ui/testing";

import { AppRoute, routing } from "#/app/routes.ts";
import {
  Hub,
  HubRequestUnconfirmed,
  LiveFleet,
  type HubRequestFailed,
  type HubState,
} from "#/rpc/Hub.ts";
import { OwnerClient } from "#/rpc/OwnerClient.ts";
import { CurrentSession } from "#/rpc/SessionService.ts";
import { testDashboard } from "#/rpc/testDashboard.ts";
import { defaultAutomationSettings } from "@fleetfrog/protocol/domain/automation";
import { defaultCleanupSettings } from "@fleetfrog/protocol/domain/cleanup";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { MachineGroupId } from "@fleetfrog/protocol/domain/machineGroup";
import { defaultPollingSettings } from "@fleetfrog/protocol/domain/polling";
import { changePreferences, defaultPreferences } from "@fleetfrog/protocol/domain/preferences";
import { TailscaleNodeId } from "@fleetfrog/protocol/domain/tailscale";

import { LiveAlerts } from "../alerts/liveAlerts.ts";
import { CurrentPreferences, PreferencesService } from "../preferences/PreferencesService.ts";

import type { ActiveAlert } from "@fleetfrog/protocol/domain/alert";
import type { Fleet, Machine } from "@fleetfrog/protocol/domain/fleet";
import type { MachineGroup } from "@fleetfrog/protocol/domain/machineGroup";
import type { PreferencesPatch } from "@fleetfrog/protocol/domain/preferences";
import type { TailscaleDevice } from "@fleetfrog/protocol/domain/tailscale";

import type { RepositoryFleet, RepositoryMachine } from "../repositories/repositoryFleet.ts";

export const at = DateTime.makeUnsafe("2026-09-01T00:00:00Z");

export const machine: RepositoryMachine = {
  id: MachineId.make("aaaaaaaa-0000-4000-8000-000000000000"),
  info: {
    hostname: "studio",
    prettyName: null,
    platform: "darwin",
    homeDirectory: "/Users/dev",
    agentVersion: "1.0.0",
    agentRuntime: "rust",
    githubCli: { _tag: "Unavailable", reason: "" },
    system: null,
  },
  customName: null,
  customIcon: null,
  groupId: null,
  connection: {
    _tag: "Online",
    since: at,
    capabilities: {
      allowedTiers: ["git", "cleanup", "update"],
      policyReadable: true,
      updatesItself: true,
    },
  },
  discoveryRoots: [{ path: "~/Code", status: "Folder" }],
  archiveFolder: null,
  archiveFolderStatus: null,
  lastDiscoveryAt: null,
  lastStatusAt: null,
  pairedAt: at,
  usage: null,
  includeInFleetStats: true,
  diskFigure: { _tag: "AllDisks" },
  update: null,
  purpose: null,
  links: [],
  features: { repositories: true, sessions: true },
  sessionCollection: [],
  t3CodeVersion: null,
  codingAgents: null,
  tailscale: null,
  trash: [],
};

export const tailscaleDevice: TailscaleDevice = {
  nodeId: TailscaleNodeId.make("nstudioCNTRL"),
  name: "studio.tail1234.ts.net",
  addresses: ["100.64.0.1"],
  os: "macOS",
  version: "1.98.2",
  updateAvailable: false,
  connection: { _tag: "Online" },
  keyExpiresAt: null,
};

export const offline = {
  ...machine,
  id: MachineId.make("bbbbbbbb-0000-4000-8000-000000000000"),
  connection: { _tag: "Offline", lastSeenAt: null } as const,
};

export const statsOnly: Machine = {
  ...machine,
  id: MachineId.make("eeeeeeee-0000-4000-8000-000000000000"),
  info: {
    ...machine.info,
    hostname: "orchard-pc",
    platform: "windows",
    homeDirectory: "C:\\Users\\dev",
    supports: [],
  },
  features: { repositories: false, sessions: false },
  connection: {
    _tag: "Online",
    since: at,
    capabilities: { allowedTiers: [], policyReadable: true, updatesItself: false },
  },
  discoveryRoots: [],
  usage: {
    cpuUsedShare: 0.25,
    memoryUsedBytes: 400,
    disks: [{ name: "C:", holdsHome: true, totalBytes: 100, freeBytes: 60, purgeableBytes: 0 }],
    sampledAt: at,
  },
};

export const fleet: RepositoryFleet = {
  hubVersion: "1.1.0",
  hubCommit: null,
  newerVersion: null,
  machines: [machine],
  groups: [],
  repositories: [],
  archive: [],
  polling: defaultPollingSettings,
  cleanup: defaultCleanupSettings,
  automation: defaultAutomationSettings,
  prices: [],
};

export const homelab: MachineGroup = {
  id: MachineGroupId.make("cccccccc-0000-4000-8000-000000000000"),
  name: "Homelab",
  color: "teal",
  icon: "server",
};

export const cloud: MachineGroup = {
  id: MachineGroupId.make("dddddddd-0000-4000-8000-000000000000"),
  name: "Cloud",
  color: null,
  icon: null,
};

export function live(value: Fleet): HubState {
  return { status: "Live", snapshot: { fleet: value, receivedAt: at } };
}

export const unconfirmed = new HubRequestUnconfirmed().message;

export const testPreferences = Effect.gen(function* () {
  const state = yield* SubscriptionRef.make(defaultPreferences);
  const saves = yield* Queue.unbounded<PreferencesPatch>();
  const outcome = yield* Ref.make<Effect.Effect<void, HubRequestFailed>>(Effect.void);

  const layer = Layer.merge(
    CurrentPreferences.toLayer(() => SubscriptionRef.changes(state)),
    Layer.mock(PreferencesService, {
      change: (patch) =>
        Effect.gen(function* () {
          const previous = yield* SubscriptionRef.get(state);
          yield* SubscriptionRef.set(state, changePreferences(previous, patch));
          yield* Queue.offer(saves, patch);
          yield* Effect.flatten(Ref.get(outcome)).pipe(
            Effect.onError(() => SubscriptionRef.set(state, previous)),
          );

          return undefined;
        }),
    }),
  );

  return { layer, state, saves, outcome };
});

const unchangedPreferences = Layer.unwrap(Effect.map(testPreferences, ({ layer }) => layer));

export function unconfirmedHub(
  stream = Stream.make(live(fleet)),
  repositories = stream,
  alerts: ReadonlyArray<ActiveAlert> = [],
) {
  const hub = Layer.succeed(Hub, {
    fleet: stream,
    repositories,
    runs: Stream.never,
    watch: () => Stream.never.pipe(Stream.withSpan("TestHub.watch")),
    request: Effect.fn("TestHub.request")(() => Effect.fail(new HubRequestUnconfirmed())),
    write: Effect.fn("TestHub.write")(() => Effect.fail(new HubRequestUnconfirmed())),
    saveInterval: Effect.fn("TestHub.saveInterval")(() => Effect.fail(new HubRequestUnconfirmed())),
    startBatch: Effect.fn("TestHub.startBatch")(() => Effect.fail(new HubRequestUnconfirmed())),
    startedBatches: Stream.never,
  });

  return Layer.mergeAll(
    LiveFleet.layer.pipe(Layer.provideMerge(hub)),
    LiveAlerts.toLayer(() => Stream.make(alerts)),
    Router.memory(routing),
    unchangedPreferences,
    CurrentSession.toLayer(() => Stream.never),
    Layer.mock(OwnerClient, {}),
  ).pipe(Layer.provideMerge(TestHost.layer()));
}

export const controlledHub = Effect.gen(function* () {
  const { requests, write, interrupts, hub: client } = yield* testDashboard;
  const state = yield* SubscriptionRef.make(live(fleet));
  const stream = SubscriptionRef.changes(state);
  const alerts = yield* SubscriptionRef.make<ReadonlyArray<ActiveAlert>>([]);

  const hub = Layer.mergeAll(
    Layer.mock(Hub, { ...client, fleet: stream }),
    LiveFleet.toLayer(() => stream),
    LiveAlerts.toLayer(() => SubscriptionRef.changes(alerts)),
    Router.memory({
      ...routing,
      url: AppRoute.Machine.href({ params: { machineId: machine.id } }),
    }),
    unchangedPreferences,
    CurrentSession.toLayer(() => Stream.never),
    Layer.mock(OwnerClient, {}),
  );

  return { sent: requests, write, interrupts, hub, state, alerts };
});

export const takeRequest = <Request extends { readonly tag: string }>(
  sent: Queue.Dequeue<Request>,
  tag: Request["tag"],
) => Queue.take(sent).pipe(Effect.repeat({ until: (request) => request.tag === tag }));
