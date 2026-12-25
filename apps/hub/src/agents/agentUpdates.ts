import { Context, DateTime, Duration, Effect, Layer } from "effect";

import { HubCommand } from "@fleetfrog/protocol/agent/rpcs";
import { AgentNotUpdatable } from "@fleetfrog/protocol/dashboard/rpcs";
import {
  AgentUpdate,
  canUpdateAgent,
  compareVersions,
} from "@fleetfrog/protocol/domain/agentUpdate";
import { Connection } from "@fleetfrog/protocol/domain/fleet";

import packageJson from "../../package.json" with { type: "json" };
import { MachineStore } from "../machines/machineStore.ts";
import { AgentSessions } from "./agentSessions.ts";

import type { MachineNotFound } from "@fleetfrog/protocol/dashboard/rpcs";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";

import type { StorageError } from "../persistence/storageFailure.ts";

const longestRestart = Duration.minutes(10);
const longestUpdate = Duration.hours(1);

const failed = (
  { version, failures }: Pick<AgentUpdate, "version" | "failures">,
  { message, at }: { readonly message: string; readonly at: DateTime.Utc },
) => AgentUpdate.cases.Failed.make({ version, failures: failures + 1, message, at });

export class AgentUpdates extends Context.Service<
  AgentUpdates,
  {
    readonly targetVersion: string;
    readonly start: (update: {
      readonly machineId: MachineId;
      readonly automatic: boolean;
    }) => Effect.Effect<void, StorageError | MachineNotFound | AgentNotUpdatable>;
    readonly fail: (failure: {
      readonly machineId: MachineId;
      readonly version: string;
      readonly message: string;
    }) => Effect.Effect<void, StorageError>;
    readonly connected: (agent: {
      readonly machineId: MachineId;
      readonly agentVersion: string;
    }) => Effect.Effect<void, StorageError>;
    readonly endOverdue: Effect.Effect<boolean, StorageError>;
  }
>()("fleetfrog/AgentUpdates") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const sessions = yield* AgentSessions;
      const machines = yield* MachineStore;
      const targetVersion = packageJson.version;
      const hubStartedAt = yield* DateTime.now;

      for (const { id } of yield* machines.all) {
        yield* machines.changeAgentUpdate(id, ({ update }) =>
          update?._tag === "Failed" && update.version !== targetVersion ? null : update,
        );
      }

      return {
        targetVersion,
        start: Effect.fn("AgentUpdates.start")(function* ({ machineId, automatic }) {
          const { update: before } = yield* machines.find(machineId);
          const agent = (yield* sessions.online).get(machineId);

          const claim = AgentUpdate.cases.Updating.make({
            version: targetVersion,
            failures: automatic ? (before?.failures ?? 0) : 0,
            since: yield* DateTime.now,
          });

          const requestUpdate = Effect.gen(function* () {
            const claimed = yield* machines.changeAgentUpdate(machineId, (machine) => {
              const connection =
                agent === undefined
                  ? Connection.cases.Offline.make({ lastSeenAt: machine.lastSeenAt })
                  : Connection.cases.Online.make({
                      since: agent.since,
                      capabilities: agent.capabilities,
                    });

              return canUpdateAgent({ ...machine, connection }, targetVersion)
                ? claim
                : machine.update;
            });

            if (!claimed) {
              return false;
            }

            const sent = yield* sessions.send(
              machineId,
              HubCommand.cases.Update.make({ version: targetVersion }),
            );

            if (sent === null) {
              yield* machines.changeAgentUpdate(machineId, ({ update }) =>
                update?._tag === "Updating" && DateTime.Equivalence(update.since, claim.since)
                  ? before
                  : update,
              );
            }

            return sent !== null;
          });

          if (!(yield* requestUpdate.pipe(Effect.uninterruptible))) {
            return yield* new AgentNotUpdatable({ machineId });
          }

          return yield* Effect.logInfo(`Asked the agent to update to ${targetVersion}`).pipe(
            Effect.annotateLogs({ machineId }),
          );
        }),
        fail: Effect.fn("AgentUpdates.fail")(function* ({ machineId, version, message }) {
          yield* Effect.logWarning("The agent couldn't update.").pipe(
            Effect.annotateLogs({ machineId }),
          );

          const at = yield* DateTime.now;

          yield* machines.changeAgentUpdate(machineId, ({ update }) => {
            if (update?._tag !== "Failed" || update.version !== version) {
              return failed({ version, failures: update?.failures ?? 0 }, { message, at });
            }

            return update.message === message ? update : { ...update, message };
          });
        }),
        connected: Effect.fn("AgentUpdates.connected")(function* ({ machineId, agentVersion }) {
          const at = yield* DateTime.now;

          yield* machines.changeAgentUpdate(machineId, ({ update }) => {
            if (update === null || compareVersions(agentVersion, update.version) >= 0) {
              return null;
            }

            return update._tag === "Failed"
              ? update
              : failed(update, {
                  message: `The agent reconnected on ${agentVersion} before the update finished.`,
                  at,
                });
          });
        }),
        endOverdue: Effect.gen(function* () {
          const now = yield* DateTime.now;
          const online = yield* sessions.online;
          let changed = false;

          const overdue = (since: DateTime.Utc, limit: Duration.Duration) =>
            DateTime.isLessThanOrEqualTo(DateTime.addDuration(since, limit), now);

          for (const { id, update: current } of yield* machines.all) {
            if (current?._tag !== "Updating") {
              continue;
            }

            const ended = yield* machines.changeAgentUpdate(id, ({ update, lastSeenAt }) => {
              if (update?._tag !== "Updating") {
                return update;
              }

              if (online.has(id)) {
                return overdue(update.since, longestUpdate)
                  ? failed(update, { message: "The update didn't finish within an hour.", at: now })
                  : update;
              }

              const goneSince = [update.since, lastSeenAt, hubStartedAt]
                .filter((time) => time !== null)
                .reduce(DateTime.max);

              return overdue(goneSince, longestRestart)
                ? AgentUpdate.cases.Missing.make({
                    version: update.version,
                    failures: update.failures,
                  })
                : update;
            });

            changed ||= ended;
          }

          return changed;
        }).pipe(Effect.withSpan("AgentUpdates.endOverdue")),
      };
    }),
  );
}
