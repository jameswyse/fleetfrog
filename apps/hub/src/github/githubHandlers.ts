import { Effect, Stream, SubscriptionRef } from "effect";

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
import { changeIgnoredOwners, GithubStore } from "./githubStore.ts";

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
          Stream.map(([settings, latest]) =>
            settings !== null && settings.connections.length > 0
              ? githubStatus(settings, latest)
              : null,
          ),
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
            (settings) => {
              const { connections, ignored } = settings ?? { connections: [], ignored: [] };

              return {
                connections: connections.some((saved) => saved.owner === owner)
                  ? connections.map((saved) => (saved.owner === owner ? connection : saved))
                  : [...connections, connection],
                ignored: ignored.filter((other) => other !== owner),
              };
            },
            Effect.fnUntraced(function* (previous) {
              if (!isSignedInAdmin(yield* sessions.viewer(headers, "write"))) {
                return yield* new Forbidden();
              }

              const holder = previous?.connections.find(
                (saved) => saved.owner !== owner && sameSecret(saved.token, token),
              );

              if (holder) {
                return yield* new GithubRejected({
                  message: `This token is already saved for ${holder.owner}. Create another one for ${owner}.`,
                });
              }

              return yield* audit.record(
                {
                  _tag: "GithubConnected",
                  login,
                  owner,
                  ...(previous?.connections.some((saved) => saved.owner === owner) && {
                    replaced: true,
                  }),
                },
                yield* dashboardActor,
              );
            }),
          );
        }).pipe(rpcStorage),
      DisconnectGithub: ({ owner }) =>
        store
          .save(
            (settings) =>
              settings && {
                ...settings,
                connections: settings.connections.filter((saved) => saved.owner !== owner),
              },
            Effect.fnUntraced(function* (previous) {
              if (previous?.connections.some((saved) => saved.owner === owner)) {
                yield* audit.record({ _tag: "GithubDisconnected", owner }, yield* dashboardActor);
              }
            }),
          )
          .pipe(rpcStorage),
      ChangeIgnoredGithubOwners: (change) =>
        store
          .save(
            (settings) => changeIgnoredOwners(settings, change),
            Effect.fnUntraced(function* (previous) {
              if (changeIgnoredOwners(previous, change) !== previous) {
                yield* audit.record(
                  { _tag: "IgnoredGithubOwnersChanged", ...change },
                  yield* dashboardActor,
                );
              }
            }),
          )
          .pipe(rpcStorage),
    };
  }),
);
