import { DateTime, Effect, Layer, Stream, SubscriptionRef, Queue } from "effect";
import { RpcClient, type RpcMessage } from "effect/rpc";
import { Router } from "effect/ui";
import { TestHost } from "effect/ui/testing";

import { AppRoute } from "#/app/routes.ts";
import { Hub, makeHubClient, HubRequestUnconfirmed, LiveFleet, type HubState } from "#/rpc/Hub.ts";
import { DashboardRpcs } from "@fleetfrog/protocol/dashboard/rpcs";
import { defaultCleanupSettings } from "@fleetfrog/protocol/domain/cleanup";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { defaultPollingSettings } from "@fleetfrog/protocol/domain/polling";

import type { DashboardClient } from "#/rpc/dashboardClient.ts";
import type { Fleet, Machine } from "@fleetfrog/protocol/domain/fleet";

const at = DateTime.makeUnsafe("2026-09-01T00:00:00Z");

export const machine: Machine = {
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
  customKind: null,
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
  update: null,
  trash: [],
};

export const offline = {
  ...machine,
  id: MachineId.make("bbbbbbbb-0000-4000-8000-000000000000"),
  connection: { _tag: "Offline", lastSeenAt: null } as const,
};

export const fleet: Fleet = {
  hubVersion: "1.1.0",
  machines: [machine],
  repositories: [],
  archive: [],
  polling: defaultPollingSettings,
  cleanup: defaultCleanupSettings,
};

export function live(value: Fleet): HubState {
  return { status: "Live", snapshot: { fleet: value, receivedAt: at }, outdated: false };
}

export const unconfirmed = new HubRequestUnconfirmed().message;

export function unconfirmedHub(stream = Stream.make(live(fleet))) {
  const hub = Layer.succeed(Hub, {
    fleet: stream,
    runs: Stream.never,
    watch: () => Stream.never.pipe(Stream.withSpan("TestHub.watch")),
    request: Effect.fn("TestHub.request")(() => Effect.fail(new HubRequestUnconfirmed())),
    write: Effect.fn("TestHub.write")(() => Effect.fail(new HubRequestUnconfirmed())),
  });

  return Layer.merge(
    LiveFleet.layer.pipe(Layer.provideMerge(hub)),
    Router.memory({ routes: AppRoute }),
  ).pipe(Layer.provideMerge(TestHost.layer()));
}

export const controlledHub = Effect.gen(function* () {
  const sent = yield* Queue.unbounded<RpcMessage.RequestId>();

  const { client, write } = yield* RpcClient.makeNoSerialization(DashboardRpcs, {
    onFromClient: ({ message }) =>
      message._tag === "Request" ? Queue.offer(sent, message.id).pipe(Effect.asVoid) : Effect.void,
  });

  const current = yield* SubscriptionRef.make<DashboardClient | null>(client);
  const hub = Layer.mock(Hub, makeHubClient(current, yield* Effect.scope));

  return { sent, write, hub };
});
