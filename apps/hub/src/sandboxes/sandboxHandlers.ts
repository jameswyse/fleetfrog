import { DateTime, Effect, Stream, SubscriptionRef } from "effect";

import { SandboxRpcs } from "@fleetfrog/protocol/dashboard/rpcs";
import { SandboxProvider, type ConnectedSandboxProvider } from "@fleetfrog/protocol/domain/sandbox";

import { AuditLog } from "../activity/auditLog.ts";
import { changeConnections } from "../connections/changeConnections.ts";
import { adminChange } from "../dashboard/adminChange.ts";
import { dashboardActor } from "../dashboard/dashboardActor.ts";
import { DashboardPresence } from "../dashboard/dashboardPresence.ts";
import { demoActionsCost } from "../demo/demoActionsUsage.ts";
import { actionsCost, GithubBilling } from "../github/githubBilling.ts";
import { GithubJobs, runningJobs, visibleJobReadings } from "../github/githubJobs.ts";
import { GithubStore } from "../github/githubStore.ts";
import { demoJobs, withoutBoat } from "../github/runningJob.ts";
import { HubConfig } from "../hubConfig.ts";
import { rpcStorage } from "../persistence/storageFailure.ts";
import { RunnerPriceStore, saveRunnerPrice } from "../settings/runnerPriceStore.ts";
import { SandboxConnections, type SandboxConnection } from "./sandboxConnections.ts";
import { SandboxesPlaceStore } from "./sandboxesPlaceStore.ts";

const watch = (provider: SandboxProvider, { store, readings }: SandboxConnection) =>
  Stream.zipLatestWith(
    SubscriptionRef.changes(store.connection),
    SubscriptionRef.changes(readings),
    (connection, { reading, failure }): ReadonlyArray<ConnectedSandboxProvider> =>
      connection === null ? [] : [{ provider, reading, failure: failure?.message ?? null }],
  );

export const SandboxHandlers = SandboxRpcs.toLayer(
  Effect.gen(function* () {
    const billing = yield* GithubBilling;
    const github = yield* GithubStore;
    const jobs = yield* GithubJobs;
    const { watchers } = yield* DashboardPresence;
    const prices = yield* RunnerPriceStore;
    const rates = SubscriptionRef.changes(prices.settings);
    const connections = yield* SandboxConnections;
    const sandboxes = yield* SandboxesPlaceStore;
    const connectionsEdit = yield* changeConnections;
    const record = yield* adminChange;
    const audit = yield* AuditLog;
    const { demo } = yield* HubConfig;

    return {
      WatchRunnerPrices: () => rates,
      UpdateRunnerPrice: ({ change }) =>
        saveRunnerPrice(prices, change, (event) =>
          dashboardActor.pipe(Effect.flatMap((by) => audit.record(event, by))),
        ).pipe(rpcStorage),
      WatchSandboxes: () =>
        Stream.zipLatestAll(
          SubscriptionRef.changes(sandboxes.before),
          demo
            ? Stream.fromEffect(
                DateTime.now.pipe(
                  Effect.map((now) => ({
                    since: DateTime.startOf(now, "month"),
                    dollars: demoActionsCost(now),
                    partial: false,
                  })),
                ),
              )
            : Stream.zipLatestAll(
                SubscriptionRef.changes(github.connection),
                SubscriptionRef.changes(billing),
              ).pipe(Stream.mapEffect(([settings, latest]) => actionsCost(settings, latest))),
          demo
            ? Stream.zipLatestWith(Stream.fromEffect(DateTime.now), rates, demoJobs)
            : Stream.zipLatestAll(
                SubscriptionRef.changes(github.connection),
                visibleJobReadings(jobs, watchers),
                rates,
              ).pipe(
                Stream.mapEffect(([settings, latest, overrides]) =>
                  runningJobs(settings, latest, overrides),
                ),
              ),
          ...SandboxProvider.literals.map((provider) => watch(provider, connections[provider])),
        ).pipe(
          Stream.map(([before, cost, running, ...providers]) => {
            const connected = providers.flat();
            const visible = withoutBoat(running, connected);

            return {
              connected,
              before,
              ...(cost !== undefined && { actionsCost: cost }),
              ...(visible.length > 0 && { jobs: visible }),
            };
          }),
        ),
      ConnectSandboxes: ({ provider, key }, { headers }) =>
        connectionsEdit(record(headers))
          .connectSandboxes(provider, key)
          .pipe(
            Effect.flatMap(({ save }) => save),
            rpcStorage,
          ),
      PlaceSandboxes: ({ before }) => sandboxes.place(before).pipe(rpcStorage),
      DisconnectSandboxes: ({ provider }, { headers }) =>
        connectionsEdit(record(headers)).disconnectSandboxes(provider).pipe(rpcStorage),
    };
  }),
);
