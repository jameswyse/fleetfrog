import { Array, Effect, Stream, SubscriptionRef } from "effect";

import {
  Forbidden,
  GithubRejected,
  GithubRpcs,
  isSignedInAdmin,
} from "@fleetfrog/protocol/dashboard/rpcs";
import { GithubOwner } from "@fleetfrog/protocol/domain/github";

import { AuditLog } from "../activity/auditLog.ts";
import { DashboardSessions } from "../auth/dashboardSessions.ts";
import { sameSecret } from "../auth/sameSecret.ts";
import { dashboardActor } from "../dashboard/dashboardActor.ts";
import { HubConfig } from "../hubConfig.ts";
import { rpcStorage } from "../persistence/storageFailure.ts";
import { readLogin } from "./githubApi.ts";
import { GithubReadings } from "./githubReadings.ts";
import { githubStatus } from "./githubStatus.ts";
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
          Stream.map(([connections, latest]) => connections && githubStatus(connections, latest)),
        ),
      ConnectGithub: ({ owner: chosen, token }, { headers }) =>
        Effect.gen(function* () {
          if (demo) {
            return yield* new GithubRejected({ message: "The demo can't connect to GitHub." });
          }

          const login = yield* readLogin(token).pipe(
            Effect.mapError(({ message }) => new GithubRejected({ message })),
          );

          const connection = {
            owner: chosen ?? GithubOwner.make(login.toLowerCase()),
            token,
            login,
          };

          const { owner } = connection;

          return yield* store.save(
            (connections) =>
              connections === null
                ? [connection]
                : connections.some((saved) => saved.owner === owner)
                  ? Array.map(connections, (saved) => (saved.owner === owner ? connection : saved))
                  : Array.append(connections, connection),
            Effect.fnUntraced(function* (previous) {
              if (!isSignedInAdmin(yield* sessions.viewer(headers, "write"))) {
                return yield* new Forbidden();
              }

              const holder = previous?.find(
                (saved) => saved.owner !== owner && sameSecret(saved.token, token),
              );

              if (holder) {
                return yield* new GithubRejected({
                  message: `This token is already saved for ${holder.owner}. Create another one for ${owner}.`,
                });
              }

              return yield* audit.record(
                { _tag: "GithubConnected", login, owner },
                yield* dashboardActor,
              );
            }),
          );
        }).pipe(rpcStorage),
      DisconnectGithub: ({ owner }) =>
        store
          .save(
            (connections) => {
              const others = connections?.filter((saved) => saved.owner !== owner) ?? [];

              return Array.isReadonlyArrayNonEmpty(others) ? others : null;
            },
            Effect.fnUntraced(function* (previous) {
              if (previous?.some((saved) => saved.owner === owner)) {
                yield* audit.record({ _tag: "GithubDisconnected", owner }, yield* dashboardActor);
              }
            }),
          )
          .pipe(rpcStorage),
    };
  }),
);
