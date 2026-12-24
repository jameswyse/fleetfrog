import { Effect, Stream, SubscriptionRef } from "effect";

import {
  Forbidden,
  GithubRejected,
  GithubRpcs,
  isSignedInAdmin,
} from "@fleetfrog/protocol/dashboard/rpcs";

import { AuditLog } from "../activity/auditLog.ts";
import { DashboardSessions } from "../auth/dashboardSessions.ts";
import { dashboardActor } from "../dashboard/dashboardActor.ts";
import { HubConfig } from "../hubConfig.ts";
import { rpcStorage } from "../persistence/storageFailure.ts";
import { readLogin } from "./githubApi.ts";
import { GithubReadings } from "./githubReadings.ts";
import { GithubStore } from "./githubStore.ts";

export const GithubHandlers = GithubRpcs.toLayer(
  Effect.gen(function* () {
    const store = yield* GithubStore;
    const readings = yield* GithubReadings;
    const sessions = yield* DashboardSessions;
    const audit = yield* AuditLog;
    const { demo } = yield* HubConfig;

    return {
      WatchGithub: () =>
        Stream.zipLatest(
          SubscriptionRef.changes(store.connection),
          SubscriptionRef.changes(readings),
        ).pipe(
          Stream.map(
            ([connection, { pullRequests, checkedAt, failure, unreadable }]) =>
              connection && {
                login: connection.login,
                checkedAt,
                failure: failure?.message ?? null,
                unreadable: [...unreadable],
                onlyOwn: [...pullRequests.values()].filter(({ onlyOwn }) => onlyOwn).length,
              },
          ),
        ),
      ConnectGithub: ({ token }, { headers }) =>
        Effect.gen(function* () {
          if (demo) {
            return yield* new GithubRejected({ message: "The demo can't connect to GitHub." });
          }

          const login = yield* readLogin(token).pipe(
            Effect.mapError(({ message }) => new GithubRejected({ message })),
          );

          return yield* store.save(
            { token, login },
            Effect.fnUntraced(function* () {
              if (!isSignedInAdmin(yield* sessions.viewer(headers, "write"))) {
                return yield* new Forbidden();
              }

              return yield* audit.record({ _tag: "GithubConnected", login }, yield* dashboardActor);
            }),
          );
        }).pipe(rpcStorage),
      DisconnectGithub: () =>
        store
          .save(
            null,
            Effect.fnUntraced(function* (previous) {
              if (previous !== null) {
                yield* audit.record({ _tag: "GithubDisconnected" }, yield* dashboardActor);
              }
            }),
          )
          .pipe(rpcStorage),
    };
  }),
);
