import { DateTime, Effect, Stream, SubscriptionRef } from "effect";

import { SandboxKeyRejected, SandboxRpcs } from "@fleetfrog/protocol/dashboard/rpcs";
import {
  SandboxProvider,
  sandboxProviderNames,
  type ConnectedSandboxProvider,
} from "@fleetfrog/protocol/domain/sandbox";

import { AuditLog } from "../activity/auditLog.ts";
import { confirmSignedInAdmin } from "../auth/confirmSignedInAdmin.ts";
import { DashboardSessions } from "../auth/dashboardSessions.ts";
import { dashboardActor } from "../dashboard/dashboardActor.ts";
import { actionsCost, GithubBilling } from "../github/githubBilling.ts";
import { GithubStore } from "../github/githubStore.ts";
import { HubConfig } from "../hubConfig.ts";
import { rpcStorage } from "../persistence/storageFailure.ts";
import { checkBoatKey } from "./boat/readBoat.ts";
import { checkExeDevToken } from "./exeDev/readExeDev.ts";
import { checkFlyToken } from "./fly/readFly.ts";
import { SandboxConnections, type SandboxConnection } from "./sandboxConnections.ts";
import { SandboxesPlaceStore } from "./sandboxesPlaceStore.ts";

const checks = { boat: checkBoatKey, exeDev: checkExeDevToken, fly: checkFlyToken };

const audited = {
  boat: { connected: { _tag: "BoatConnected" }, disconnected: { _tag: "BoatDisconnected" } },
  exeDev: { connected: { _tag: "ExeDevConnected" }, disconnected: { _tag: "ExeDevDisconnected" } },
  fly: { connected: { _tag: "FlyConnected" }, disconnected: { _tag: "FlyDisconnected" } },
} as const;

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
    const connections = yield* SandboxConnections;
    const sandboxes = yield* SandboxesPlaceStore;
    const sessions = yield* DashboardSessions;
    const audit = yield* AuditLog;
    const { demo } = yield* HubConfig;

    return {
      WatchSandboxes: () =>
        Stream.zipLatestAll(
          SubscriptionRef.changes(sandboxes.before),
          demo
            ? Stream.fromEffect(
                DateTime.now.pipe(
                  Effect.map((now) => ({
                    since: DateTime.startOf(now, "month"),
                    dollars: 3.64,
                    partial: false,
                  })),
                ),
              )
            : Stream.zipLatestAll(
                SubscriptionRef.changes(github.connection),
                SubscriptionRef.changes(billing),
              ).pipe(Stream.mapEffect(([settings, latest]) => actionsCost(settings, latest))),
          ...SandboxProvider.literals.map((provider) => watch(provider, connections[provider])),
        ).pipe(
          Stream.map(([before, cost, ...connected]) => ({
            connected: connected.flat(),
            before,
            ...(cost !== undefined && { actionsCost: cost }),
          })),
        ),
      ConnectSandboxes: ({ provider, key }, { headers }) =>
        Effect.gen(function* () {
          if (demo) {
            return yield* new SandboxKeyRejected({
              message: `The demo can't connect to ${sandboxProviderNames[provider]}.`,
            });
          }

          yield* checks[provider](key).pipe(
            Effect.mapError(({ message }) => new SandboxKeyRejected({ message })),
          );

          return yield* connections[provider].store.save(
            () => ({ key }),
            Effect.fnUntraced(function* (previous) {
              yield* confirmSignedInAdmin(sessions, headers);

              return yield* audit.record(
                { ...audited[provider].connected, ...(previous !== null && { replaced: true }) },
                yield* dashboardActor,
              );
            }),
          );
        }).pipe(rpcStorage),
      PlaceSandboxes: ({ before }) => sandboxes.place(before).pipe(rpcStorage),
      DisconnectSandboxes: ({ provider }) =>
        connections[provider].store
          .save(
            () => null,
            Effect.fnUntraced(function* (previous) {
              if (previous !== null) {
                yield* audit.record(audited[provider].disconnected, yield* dashboardActor);
              }
            }),
          )
          .pipe(rpcStorage),
    };
  }),
);
