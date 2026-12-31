import { DateTime, Effect, SubscriptionRef } from "effect";

import { SandboxProvider, sandboxProviderNames } from "@fleetfrog/protocol/domain/sandbox";

import { requestSandboxReading } from "../sandboxes/requestSandboxReading.ts";
import { SandboxConnections } from "../sandboxes/sandboxConnections.ts";

import type { AwakeSandbox, NotAwakeSandbox } from "@fleetfrog/protocol/domain/sandbox";

import type { MobileAccount } from "./mobileSessions.ts";

const share = (value: number | undefined) =>
  value === undefined ? null : Math.max(0, Math.min(value, 1));

function sandbox(row: AwakeSandbox | NotAwakeSandbox) {
  const running = "awakeSince" in row ? row : null;

  return {
    id: row.id,
    name: row.name,
    state: "state" in row ? row.state : "running",
    awake: running !== null,
    awakeSince: running?.awakeSince ? DateTime.formatIso(running.awakeSince) : null,
    vcpus: row.vcpus,
    memoryBytes: row.memoryBytes,
    diskBytes: running?.disk?.totalBytes ?? row.diskLimitBytes ?? null,
    cpu: share(running?.usage?.cpuShare),
    memory: share(running?.usage?.memoryShare),
    disk: share(running?.disk?.share),
    dollarsPerHour: running?.dollarsPerHour ?? null,
    dollarsThisMonth: row.dollarsThisMonth,
    currency: "USD",
  };
}

export const mobileSandboxes = Effect.fnUntraced(function* ({ role }: MobileAccount) {
  if (role !== "admin") {
    return null;
  }

  const connections = yield* SandboxConnections;

  const results = yield* Effect.forEach(
    SandboxProvider.literals,
    Effect.fnUntraced(function* (provider) {
      const source = connections[provider];
      const connection = yield* SubscriptionRef.get(source.store.connection);

      if (!connection) {
        return [];
      }

      const { reading, failure } = yield* requestSandboxReading(source, connection);

      return [
        {
          provider,
          name: sandboxProviderNames[provider],
          readAt: reading && DateTime.formatIso(reading.readAt),
          failure: failure?.message ?? null,
          sandboxes: reading ? [...reading.awake, ...reading.notAwake].map(sandbox) : [],
        },
      ];
    }),
    { concurrency: "unbounded" },
  );

  const providers = results.flat();
  const known = providers.every(({ readAt, failure }) => readAt !== null && failure === null);

  return {
    count: known ? providers.reduce((sum, row) => sum + row.sandboxes.length, 0) : null,
    providers,
  };
});
