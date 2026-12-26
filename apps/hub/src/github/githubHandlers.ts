import { DateTime, Effect, Stream, SubscriptionRef } from "effect";

import {
  CurrentViewer,
  Forbidden,
  isSignedInAdmin,
  viewerRole,
  NotSignedIn,
  GithubRejected,
  GithubRpcs,
} from "@fleetfrog/protocol/dashboard/rpcs";
import { GithubOwner } from "@fleetfrog/protocol/domain/github";

import { AuditLog } from "../activity/auditLog.ts";
import { confirmSignedInAdmin } from "../auth/confirmSignedInAdmin.ts";
import { DashboardSessions } from "../auth/dashboardSessions.ts";
import { sameSecret } from "../auth/sameSecret.ts";
import { UserStore } from "../auth/userStore.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { dashboardActor } from "../dashboard/dashboardActor.ts";
import { HubConfig } from "../hubConfig.ts";
import { rpcStorage, streamStorage } from "../persistence/storageFailure.ts";
import { readAccount } from "./githubApi.ts";
import { GithubReadings } from "./githubReadings.ts";
import { githubStatus } from "./githubStatus.ts";
import { GithubStore, saveIgnoredOwners } from "./githubStore.ts";
import { pullRequestPage } from "./pullRequestPage.ts";

export const GithubHandlers = GithubRpcs.toLayer(
  Effect.gen(function* () {
    const users = yield* UserStore;
    const feed = yield* FleetFeed;
    const store = yield* GithubStore;
    const readings = yield* GithubReadings;
    const sessions = yield* DashboardSessions;
    const audit = yield* AuditLog;
    const { demo } = yield* HubConfig;

    return {
      LinkGithub: ({ token }) =>
        Effect.gen(function* () {
          const viewer = yield* CurrentViewer;

          if (viewer._tag === "Anyone") {
            return yield* new NotSignedIn();
          }

          if (demo) {
            return yield* new GithubRejected({ message: "The demo can't connect to GitHub." });
          }

          const account =
            token === null
              ? null
              : yield* readAccount(token).pipe(
                  Effect.mapError(({ message }) => new GithubRejected({ message })),
                );

          return yield* users.linkGithub(viewer.userId, account);
        }).pipe(rpcStorage),
      WatchGithubLogin: () =>
        Stream.unwrap(
          CurrentViewer.useSync((viewer) =>
            demo || viewer._tag === "Anyone"
              ? Stream.make(null)
              : users.githubViewer(viewer.userId).pipe(
                  Stream.map((account) => account && { login: account.login }),
                  Stream.changes,
                ),
          ),
        ).pipe(streamStorage),
      WatchPullRequests: (input) =>
        Stream.unwrap(
          CurrentViewer.useSync((viewer) =>
            Stream.zipLatestAll(
              feed.watch(viewerRole(viewer)),
              viewer._tag === "Anyone" ? Stream.make(null) : users.githubViewer(viewer.userId),
              SubscriptionRef.changes(store.connection),
              SubscriptionRef.changes(readings),
              Stream.tick("1 minute"),
            ).pipe(
              Stream.mapEffect(([fleet, account, settings, latest]) =>
                Effect.map(DateTime.now, (now) =>
                  pullRequestPage(fleet, input, account, settings, latest, now, { demo }),
                ),
              ),
              Stream.changes,
            ),
          ),
        ).pipe(streamStorage),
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

          const viewer = yield* CurrentViewer;

          if (!isSignedInAdmin(viewer)) {
            return yield* new Forbidden();
          }

          const { login, id } = yield* readAccount(token).pipe(
            Effect.mapError(({ message }) => new GithubRejected({ message })),
          );

          const connection = {
            owner: chosen ?? GithubOwner.make(login.toLowerCase()),
            token,
            login,
            verified: { user: viewer.userId, id },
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
              yield* confirmSignedInAdmin(sessions, headers);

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
        saveIgnoredOwners(store, change, (event) =>
          dashboardActor.pipe(Effect.flatMap((by) => audit.record(event, by))),
        ).pipe(rpcStorage),
    };
  }),
);
