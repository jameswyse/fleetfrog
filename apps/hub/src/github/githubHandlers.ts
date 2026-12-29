import { DateTime, Effect, Stream, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";

import {
  CurrentViewer,
  Forbidden,
  isSignedInAdmin,
  viewerRole,
  NotSignedIn,
  GithubRejected,
  GithubRpcs,
} from "@fleetfrog/protocol/dashboard/rpcs";

import { AuditLog } from "../activity/auditLog.ts";
import { UserStore } from "../auth/userStore.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { changeConnections } from "../connections/changeConnections.ts";
import { adminChange } from "../dashboard/adminChange.ts";
import { ChangeNotices } from "../dashboard/changeNotices.ts";
import { dashboardActor } from "../dashboard/dashboardActor.ts";
import { withPullRequestSessions } from "../history/folderSessions.ts";
import { HubConfig } from "../hubConfig.ts";
import { rpcStorage, streamStorage } from "../persistence/storageFailure.ts";
import { lookupGithubUser } from "./githubApi.ts";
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
    const sessionsSql = yield* SqlClient.SqlClient;
    const connectionsEdit = yield* changeConnections;
    const record = yield* adminChange;
    const notices = yield* ChangeNotices;
    const audit = yield* AuditLog;
    const { demo } = yield* HubConfig;

    return {
      LinkGithub: ({ username }) =>
        Effect.gen(function* () {
          const viewer = yield* CurrentViewer;

          if (viewer._tag === "Anyone") {
            return yield* new NotSignedIn();
          }

          if (demo) {
            return yield* new GithubRejected({ message: "The demo can't connect to GitHub." });
          }

          const account =
            username === null
              ? null
              : yield* lookupGithubUser(viewer.userId, username).pipe(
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
          CurrentViewer.useSync((viewer) => {
            const pages = Stream.zipLatestAll(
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
            );

            if (viewer._tag === "Anyone") {
              return pages;
            }

            const changes = notices.watch(viewer.userId).pipe(
              Stream.filter((topics) => topics.includes("sessions")),
              Stream.as(undefined),
              Stream.prepend([undefined]),
            );

            return Stream.zipLatest(pages, changes).pipe(
              Stream.mapEffect(([page]) =>
                withPullRequestSessions(
                  sessionsSql,
                  { owner: viewer.userId, projects: "all" },
                  page,
                ),
              ),
              Stream.changes,
            );
          }),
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
      ConnectGithub: ({ owner, token }, { headers }) =>
        Effect.gen(function* () {
          const viewer = yield* CurrentViewer;

          if (!isSignedInAdmin(viewer)) {
            return yield* new Forbidden();
          }

          const { save } = yield* connectionsEdit(record(headers)).connectGithub(
            viewer.userId,
            owner,
            token,
          );

          return yield* save;
        }).pipe(rpcStorage),
      DisconnectGithub: ({ owner }, { headers }) =>
        connectionsEdit(record(headers)).disconnectGithub(owner).pipe(rpcStorage),
      ChangeIgnoredGithubOwners: (change) =>
        saveIgnoredOwners(store, change, (event) =>
          dashboardActor.pipe(Effect.flatMap((by) => audit.record(event, by))),
        ).pipe(rpcStorage),
    };
  }),
);
