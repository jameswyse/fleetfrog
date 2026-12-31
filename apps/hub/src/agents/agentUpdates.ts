import { Context, DateTime, Duration, Effect, Layer, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";

import { HubCommand } from "@fleetfrog/protocol/agent/rpcs";
import { AgentNotUpdatable } from "@fleetfrog/protocol/dashboard/rpcs";
import {
  AgentUpdate,
  canUpdateAgent,
  compareVersions,
} from "@fleetfrog/protocol/domain/agentUpdate";
import { Connection, machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { HubEvent } from "@fleetfrog/protocol/domain/hubEvent";

import { ActivityStore } from "../activity/activityStore.ts";
import { hubVersion, releaseBuild } from "../hubBuild.ts";
import { HubConfig } from "../hubConfig.ts";
import { MachineStore } from "../machines/machineStore.ts";
import {
  type AgentRelease,
  checkedRelease,
  missingDownload,
  waitingForRelease,
  watchAgentRelease,
} from "./agentRelease.ts";
import { AgentSessions } from "./agentSessions.ts";
import { FileTransfers } from "./fileTransfers.ts";

import type { MachineNotFound } from "@fleetfrog/protocol/dashboard/rpcs";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";

import type { MachineRecord } from "../machines/machineStore.ts";
import type { StorageError } from "../persistence/storageFailure.ts";
import type { OnlineAgent } from "./agentSessions.ts";

export const steadyFor = Duration.minutes(2);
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
    readonly release: SubscriptionRef.SubscriptionRef<AgentRelease>;
    readonly start: (update: {
      readonly machineId: MachineId;
      readonly automatic: boolean;
    }) => Effect.Effect<
      typeof HubEvent.cases.AgentUpdateStarted.Type,
      StorageError | MachineNotFound | AgentNotUpdatable
    >;
    readonly fail: (failure: {
      readonly machineId: MachineId;
      readonly version: string;
      readonly message: string;
      readonly rolledBack?: boolean;
    }) => Effect.Effect<void, StorageError>;
    readonly connected: (agent: {
      readonly machineId: MachineId;
      readonly agentVersion: string;
    }) => Effect.Effect<void, StorageError>;
    readonly settle: Effect.Effect<boolean, StorageError>;
  }
>()("fleetfrog/AgentUpdates") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const sessions = yield* AgentSessions;
      const machines = yield* MachineStore;
      const activity = yield* ActivityStore;
      const transfers = yield* FileTransfers;
      const sql = yield* SqlClient.SqlClient;
      const targetVersion = hubVersion;
      const hubStartedAt = yield* DateTime.now;

      const checkRelease = (yield* HubConfig).checkForReleases;
      const release = yield* watchAgentRelease(targetVersion, checkRelease);

      const obsoleteFailure = ({ update }: Pick<MachineRecord, "update">) =>
        update?._tag === "Failed" &&
        (update.version !== targetVersion ||
          (!releaseBuild &&
            checkRelease &&
            !update.rolledBack &&
            missingDownload(targetVersion, update.message)));

      for (const machine of (yield* machines.all).filter(obsoleteFailure)) {
        yield* machines.changeAgentUpdate(machine.id, (current) =>
          obsoleteFailure(current) ? null : current.update,
        );
      }

      return {
        targetVersion,
        release,
        start: Effect.fn("AgentUpdates.start")(function* ({ machineId, automatic }) {
          const files = yield* automatic ? SubscriptionRef.get(release) : checkedRelease(release);
          const machine = yield* machines.find(machineId);

          if (waitingForRelease(files, machine.info)) {
            return yield* new AgentNotUpdatable({ machineId, pendingRelease: targetVersion });
          }

          const agent = (yield* sessions.online).get(machineId);
          const since = yield* DateTime.now;
          let before: AgentUpdate | null = null;

          const requestUpdate = Effect.gen(function* () {
            const claimed = yield* machines
              .changeAgentUpdate(machineId, (current) => {
                const connection =
                  agent === undefined
                    ? Connection.cases.Offline.make({ lastSeenAt: current.lastSeenAt })
                    : Connection.cases.Online.make({
                        since: agent.since,
                        capabilities: agent.capabilities,
                      });

                before = current.update;

                return canUpdateAgent({ ...current, connection }, targetVersion)
                  ? AgentUpdate.cases.Updating.make({
                      version: targetVersion,
                      failures: automatic ? (current.update?.failures ?? 0) : 0,
                      since,
                    })
                  : current.update;
              })
              .pipe(
                Effect.flatMap(
                  Effect.fnUntraced(function* (started) {
                    if (
                      started &&
                      ((yield* activity.unfinished({ _tag: "Machine", machineId })).length > 0 ||
                        (automatic && (yield* transfers.busy).has(machineId)))
                    ) {
                      return yield* new AgentNotUpdatable({ machineId, busy: true });
                    }

                    return started;
                  }),
                ),
                sql.withTransaction,
              );

            if (!claimed) {
              return false;
            }

            const sent = yield* sessions.send(
              machineId,
              HubCommand.cases.Update.make({ version: targetVersion }),
            );

            if (sent === null) {
              yield* machines.changeAgentUpdate(machineId, ({ update }) =>
                update?._tag === "Updating" && DateTime.Equivalence(update.since, since)
                  ? before
                  : update,
              );
            }

            return sent !== null;
          });

          if (!(yield* requestUpdate.pipe(Effect.uninterruptible))) {
            return yield* new AgentNotUpdatable({ machineId });
          }

          yield* Effect.logInfo(`Asked the agent to update to ${targetVersion}`).pipe(
            Effect.annotateLogs({ machineId }),
          );

          return HubEvent.cases.AgentUpdateStarted.make({
            machineId,
            machineName: machineLabel(machine),
            version: targetVersion,
          });
        }),
        fail: Effect.fn("AgentUpdates.fail")(function* ({
          machineId,
          version,
          message,
          rolledBack,
        }) {
          yield* Effect.logWarning("The agent couldn't update.").pipe(
            Effect.annotateLogs({ machineId }),
          );

          const at = yield* DateTime.now;

          const files = yield* SubscriptionRef.get(release);

          yield* machines.changeAgentUpdate(machineId, ({ update, info }) => {
            const failure =
              update?._tag === "Failed" && update.version === version
                ? update
                : failed({ version, failures: update?.failures ?? 0 }, { message, at });

            if (rolledBack) {
              return { ...failure, message, rolledBack: true };
            }

            if (
              !failure.rolledBack &&
              ((!releaseBuild && files === "unknown") || waitingForRelease(files, info)) &&
              missingDownload(version, message)
            ) {
              return { ...failure, message, failures: 0 };
            }

            return failure.message === message ? failure : { ...failure, message };
          });
        }),
        connected: Effect.fn("AgentUpdates.connected")(function* ({ machineId, agentVersion }) {
          const at = yield* DateTime.now;

          yield* machines.changeAgentUpdate(machineId, ({ update }) => {
            if (update?.version !== targetVersion) {
              return null;
            }

            if (compareVersions(agentVersion, targetVersion) >= 0) {
              return update._tag === "Failed" ? null : update;
            }

            return update._tag === "Failed"
              ? update
              : failed(update, {
                  message: `The agent reconnected on ${agentVersion} before the update finished.`,
                  at,
                });
          });
        }),
        settle: Effect.gen(function* () {
          const now = yield* DateTime.now;
          const online = yield* sessions.online;
          let changed = false;

          const overdue = (since: DateTime.Utc, limit: Duration.Duration) =>
            DateTime.isLessThanOrEqualTo(DateTime.addDuration(since, limit), now);

          const isSteady = ({ since, lastHeartbeatAt }: OnlineAgent) =>
            lastHeartbeatAt - since.epochMilliseconds >= Duration.toMillis(steadyFor);

          for (const { id, update: current } of yield* machines.all) {
            if (current === null || current._tag === "Failed") {
              continue;
            }

            const agent = online.get(id);

            const ended = yield* machines.changeAgentUpdate(id, ({ update, info, lastSeenAt }) => {
              if (update === null || update._tag === "Failed") {
                return update;
              }

              const updated = compareVersions(info.agentVersion, update.version) >= 0;

              if (updated && agent !== undefined && isSteady(agent)) {
                return null;
              }

              if (update._tag === "Missing") {
                return update;
              }

              const waitedSince = DateTime.max(update.since, hubStartedAt);
              const goneSince = DateTime.max(waitedSince, lastSeenAt ?? waitedSince);

              if (
                !overdue(waitedSince, longestUpdate) &&
                (agent !== undefined || !overdue(goneSince, longestRestart))
              ) {
                return update;
              }

              return agent !== undefined && !updated
                ? failed(update, { message: "The update didn't finish within an hour.", at: now })
                : AgentUpdate.cases.Missing.make({
                    version: update.version,
                    failures: update.failures,
                  });
            });

            changed ||= ended;
          }

          return changed;
        }).pipe(Effect.withSpan("AgentUpdates.settle")),
      };
    }),
  );
}
