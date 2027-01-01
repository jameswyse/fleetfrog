import { DateTime, SubscriptionRef, Effect, Option, PubSub, Schema, Stream } from "effect";
import { SqlClient } from "effect/sql";

import {
  ProjectRpcs,
  CurrentCaller,
  Denied,
  EditRejection,
  LiveProjects,
  ProjectsUnavailable,
} from "@fleetfrog/protocol/dashboard/clientRpcs";
import { iconHeader, iconVersion } from "@fleetfrog/protocol/domain/savedIcon";

import { AgentSessions } from "../agents/agentSessions.ts";
import { FileTransfers } from "../agents/fileTransfers.ts";
import { Alerts } from "../alerts/alerts.ts";
import { requestCleanup } from "../approvals/reviewContainerCleanup.ts";
import { requestPackageCacheCleanup } from "../approvals/reviewPackageCache.ts";
import { requestServiceUpdate } from "../approvals/reviewServiceUpdate.ts";
import { UserStore } from "../auth/userStore.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { DashboardPresence } from "../dashboard/dashboardPresence.ts";
import { ActionsUsageReader } from "../github/actionsUsage.ts";
import { GithubReadings } from "../github/githubReadings.ts";
import { GithubStore } from "../github/githubStore.ts";
import { pullRequestPage } from "../github/pullRequestPage.ts";
import { withPullRequestSessions } from "../history/folderSessions.ts";
import { HubConfig } from "../hubConfig.ts";
import { withDevicePicture } from "../icons/dashboardIcons.ts";
import { withPicture, fromEarlierDashboard } from "../icons/iconPictures.ts";
import { ContainerControls } from "../machines/containerControl.ts";
import { ContainerLogs } from "../machines/containerLogs.ts";
import { checkContainerUpdates } from "../machines/containers.ts";
import { PackageCacheActions } from "../machines/packageCacheActions.ts";
import { rpcStorage, streamStorage } from "../persistence/storageFailure.ts";
import { manageDirectory, readDirectory } from "../projects/projectDirectory.ts";
import {
  changeProblemMerge,
  changeProblemUpdate,
  postProblemUpdate,
  closeProblem,
  countOpenProblems,
  deleteProblemRecord,
  readRankedProblems,
  readProblems,
  reportProblem,
} from "../projects/projectProblems.ts";
import { projectSnapshot } from "../projects/projectSnapshot.ts";
import { ProjectStore, type EditFailure } from "../projects/projectStore.ts";
import { visibleMachines } from "../projects/visibleMachines.ts";
import { visibleRepositories } from "../projects/visibleRepositories.ts";
import { PreferencesStore } from "../settings/preferencesStore.ts";
import { agentGuide } from "./agentGuide.ts";
import { requireOwner } from "./clientAuthenticationLive.ts";
import { issueGrant, updateGrant, revokeGrant, listGrants } from "./clientGrants.ts";
import { currentOrigin } from "./currentOrigin.ts";
import { listContainers } from "./listContainers.ts";
import { approveSignIn } from "./oauth/clientSignIns.ts";
import { reviewSignIn } from "./oauth/reviewSignIn.ts";

import type { DirectoryChange } from "@fleetfrog/protocol/dashboard/projectDirectory";
import type { UserId } from "@fleetfrog/protocol/domain/user";
import type { ProjectCommand } from "@fleetfrog/protocol/projects";

function rejection(error: EditFailure) {
  switch (error._tag) {
    case "ProjectsUnavailable":
      return error;
    case "CommandIdReused":
      return EditRejection.cases.CommandIdReused.make({});
    case "RevisionConflict":
      return EditRejection.cases.RevisionConflict.make({
        expected: error.expected,
        actual: error.actual,
      });
    case "ProjectNotVisible":
      return EditRejection.cases.ProjectNotVisible.make({ projectId: error.projectId });
    case "ProjectMissing":
      return EditRejection.cases.ProjectMissing.make({ projectId: error.projectId });
    case "DuplicateLink":
      return EditRejection.cases.DuplicateLink.make({ linkId: error.linkId });
    case "LinkMissing":
      return EditRejection.cases.LinkMissing.make({ linkId: error.linkId });

    default: {
      const _exhaustive: never = error;

      return _exhaustive;
    }
  }
}

const equivalent = Schema.toEquivalence(LiveProjects);

export const ProjectHandlers = ProjectRpcs.toLayer(
  Effect.gen(function* () {
    const store = yield* ProjectStore;
    const sessions = yield* AgentSessions;
    const controls = yield* ContainerControls;
    const logs = yield* ContainerLogs;
    const feed = yield* FleetFeed;
    const transfers = yield* FileTransfers;
    const alerts = yield* Alerts;
    const actionsUsage = yield* ActionsUsageReader;
    const users = yield* UserStore;
    const preferences = yield* PreferencesStore;
    const github = yield* GithubStore;
    const readings = yield* GithubReadings;
    const { watchers } = yield* DashboardPresence;
    const sessionsSql = yield* SqlClient.SqlClient;
    const { demo } = yield* HubConfig;
    const changes = yield* PubSub.unbounded<UserId>();
    const notify = (owner: UserId) => PubSub.publish(changes, owner);

    const read = Effect.gen(function* () {
      const caller = yield* CurrentCaller;
      const saved = yield* store.list(caller.owner);
      const fleet = yield* feed.current(caller.role);
      const selection = yield* caller.projects;

      return { fleet, selection, snapshot: projectSnapshot(saved, fleet, selection) };
    }).pipe(rpcStorage);

    const adminReader = Effect.gen(function* () {
      const caller = yield* CurrentCaller;

      if (caller.role !== "admin") {
        return yield* new Denied();
      }

      if (caller._tag === "Grant") {
        yield* caller.settings;
      }

      return { role: caller.role, signedIn: true };
    });

    const recheckBillingAccess = Effect.gen(function* () {
      const caller = yield* CurrentCaller;

      if (caller._tag === "Grant") {
        return yield* caller.settings;
      }

      yield* caller.projects;

      return yield* users.find(caller.owner).pipe(
        Effect.catchTag("UserNotFound", () => Effect.fail(new Denied())),
        Effect.filterOrFail(
          (user) => user.role === "admin",
          () => new Denied(),
        ),
        Effect.asVoid,
      );
    });

    const edit = Effect.fnUntraced(function* (command: ProjectCommand) {
      const caller = yield* CurrentCaller;

      return yield* store.execute(caller, command).pipe(
        rpcStorage,
        Effect.mapError((error) =>
          error._tag === "Denied" || error._tag === "StorageUnavailable" ? error : rejection(error),
        ),
        Effect.timeoutOrElse({
          duration: "10 seconds",
          orElse: () => Effect.fail(new ProjectsUnavailable()),
        }),
      );
    });

    const arrange = (change: DirectoryChange, legacyIcons = false) =>
      requireOwner.pipe(
        Effect.flatMap((caller) =>
          manageDirectory(caller, change, legacyIcons).pipe(Effect.ensuring(notify(caller.owner))),
        ),
        rpcStorage,
      );

    return ProjectRpcs.of({
      Guide: () =>
        Effect.gen(function* () {
          const { owner } = yield* CurrentCaller;

          return agentGuide(yield* preferences.get(owner), yield* transfers.folders);
        }).pipe(rpcStorage),
      DeleteRecord: (input) => deleteProblemRecord(input),
      PostProblemUpdate: (input) => postProblemUpdate(input),
      EditProblemUpdate: (input) => changeProblemUpdate(input, input.text),
      DeleteProblemUpdate: (input) => changeProblemUpdate(input, null),
      ReportProblem: (input) => reportProblem(input),
      MergeProblems: (input) => changeProblemMerge(input, "merge"),
      SeparateProblem: (input) => changeProblemMerge(input, "separate"),
      CloseProblem: (input) => closeProblem(input),
      ReadProblems: (input) => readProblems(input),
      RankedProblems: (input) => readRankedProblems(input),
      OpenProblems: () => countOpenProblems(),
      ReadProjects: () => read.pipe(Effect.map(({ snapshot }) => snapshot)),
      ReadPullRequests: (input) =>
        Effect.gen(function* () {
          const caller = yield* CurrentCaller;
          const { fleet, selection, snapshot } = yield* read;

          const allowed =
            selection === "all"
              ? undefined
              : new Set(snapshot.repositories.map((repo) => repo.key));

          const account = yield* Stream.runHead(users.githubViewer(caller.owner));

          const result = pullRequestPage(
            fleet,
            { query: "", filter: "all", ...input, repositories: null },
            Option.getOrNull(account),
            yield* SubscriptionRef.get(github.connection),
            yield* SubscriptionRef.get(readings),
            yield* DateTime.now,
            { demo, allowed, watched: (yield* SubscriptionRef.get(watchers)) > 0 },
          );

          const projects = yield* caller.history.pipe(
            Effect.catchTag("Denied", () => Effect.succeed(null)),
          );

          return projects === null
            ? result
            : yield* withPullRequestSessions(
                sessionsSql,
                { owner: caller.owner, projects },
                result,
              );
        }).pipe(rpcStorage),
      ReadRepositories: () =>
        read.pipe(
          Effect.map(({ fleet, selection, snapshot }) =>
            visibleRepositories(fleet, snapshot, selection),
          ),
        ),
      ReadActionsUsage: ({ period }) =>
        adminReader.pipe(
          Effect.andThen(actionsUsage(period)),
          Effect.tap(() => recheckBillingAccess),
          rpcStorage,
        ),
      ReadAlerts: () => Effect.flatMap(adminReader, alerts.withDismissed),
      ReadPastAlerts: (query) =>
        Effect.flatMap(adminReader, (reader) => alerts.past(reader, query)).pipe(rpcStorage),
      ReadDockerLogs: (input) =>
        CurrentCaller.use((caller) => {
          if (caller.role !== "admin" || caller._tag !== "Grant") {
            return Effect.fail(new Denied());
          }

          return caller.containerControl.pipe(
            Effect.andThen(logs.open(input, caller.owner, caller.id)),
            Effect.flatMap(Stream.runHead),
            Effect.flatMap(Effect.fromOption),
            Effect.tap(() => caller.containerControl),
            Effect.catchTag("NoSuchElementError", () => Effect.fail(new Denied())),
          );
        }).pipe(rpcStorage),
      RequestServiceUpdate: (input) =>
        CurrentCaller.use((caller) =>
          caller.role === "admin" && caller._tag === "Grant"
            ? requestServiceUpdate(caller, input)
            : Effect.fail(new Denied()),
        ).pipe(rpcStorage),
      ReadPackageCaches: ({ machine }) =>
        CurrentCaller.use((caller) =>
          caller.role === "admin" && caller._tag === "Grant"
            ? caller.fleetActions.pipe(
                Effect.andThen(
                  PackageCacheActions.use((caches) =>
                    caches.measureForClient(machine, caller.owner, caller.id),
                  ),
                ),
                Effect.tap(() => caller.fleetActions),
              )
            : Effect.fail(new Denied()),
        ).pipe(rpcStorage),
      RequestPackageCacheCleanup: (input) =>
        CurrentCaller.use((caller) =>
          caller.role === "admin" && caller._tag === "Grant"
            ? requestPackageCacheCleanup(caller, input)
            : Effect.fail(new Denied()),
        ).pipe(rpcStorage),
      RequestDockerCleanup: (input) =>
        CurrentCaller.use((caller) =>
          caller.role === "admin" && caller._tag === "Grant"
            ? requestCleanup(caller, input)
            : Effect.fail(new Denied()),
        ).pipe(rpcStorage),
      CheckDockerUpdates: ({ machine }) =>
        CurrentCaller.use((caller) => {
          if (caller.role !== "admin" || caller._tag !== "Grant") {
            return Effect.fail(new Denied());
          }

          return caller.containerControl.pipe(
            Effect.andThen(checkContainerUpdates(sessions, machine)),
          );
        }).pipe(rpcStorage),
      ControlDocker: (input) =>
        CurrentCaller.use((caller) => {
          if (caller.role !== "admin" || caller._tag !== "Grant") {
            return Effect.fail(new Denied());
          }

          return caller.containerControl.pipe(
            Effect.andThen(controls.run(input, caller.owner, caller.id)),
          );
        }).pipe(rpcStorage),
      TransferFiles: ({ request }) => transfers.request(request).pipe(rpcStorage),
      ReadContainers: (query) => listContainers(feed, query).pipe(rpcStorage),
      ReadMachines: ({ machine }) =>
        read.pipe(
          Effect.map(({ fleet, snapshot }) =>
            visibleMachines(fleet, snapshot).filter(
              ({ machineId }) => machine === undefined || machineId === machine,
            ),
          ),
        ),
      WatchProjects: (_, { headers }) =>
        Stream.unwrap(
          Effect.gen(function* () {
            const caller = yield* CurrentCaller;
            const { owner, role } = caller;

            const picture = headers[iconHeader] === "2" ? withDevicePicture : withPicture;
            const subscription = yield* PubSub.subscribe(changes);

            const updates = Stream.fromSubscription(subscription).pipe(
              Stream.filter((id) => id === owner),
              Stream.prepend([owner]),
            );

            return Stream.zipLatestAll(store.watch(owner), feed.watch(role), updates).pipe(
              Stream.mapEffect(
                Effect.fnUntraced(function* ([saved, fleet]) {
                  const directory = caller._tag === "Owner" ? yield* readDirectory(owner) : null;

                  return {
                    ...projectSnapshot(saved, fleet, yield* caller.projects),
                    directory:
                      directory && headers[iconHeader] !== iconVersion
                        ? {
                            ...directory,
                            groups: directory.groups.map(picture),
                            appearances: directory.appearances.map(picture),
                          }
                        : directory,
                  };
                }),
              ),
              Stream.changesWith(equivalent),
              streamStorage,
            );
          }),
        ),
      Create: (input) => edit({ ...input, _tag: "Create" }),
      Rename: (input, { headers }) =>
        Effect.gen(function* () {
          const caller = yield* CurrentCaller;

          if (caller._tag !== "Owner" || headers[iconHeader] === iconVersion || !input.appearance) {
            return yield* edit({ ...input, _tag: "Rename" });
          }

          const directory = yield* readDirectory(caller.owner).pipe(rpcStorage);

          const stored = directory?.appearances.find(
            ({ projectId }) => projectId === input.projectId,
          );

          return yield* edit({
            ...input,
            appearance: fromEarlierDashboard(input.appearance, stored?.icon),
            _tag: "Rename",
          });
        }),
      Delete: (input) => edit({ ...input, _tag: "Delete" }),
      Link: (input) => edit({ ...input, _tag: "Link" }),
      Correct: (input) => edit({ ...input, _tag: "Correct" }),
      Unlink: (input) => edit({ ...input, _tag: "Unlink" }),
      AddReference: (input) => edit({ ...input, _tag: "AddReference" }),
      EditReference: (input) => edit({ ...input, _tag: "EditReference" }),
      RemoveReference: (input) => edit({ ...input, _tag: "RemoveReference" }),
      OrderServices: (input) => edit({ ...input, _tag: "OrderServices" }),
      SaveGroups: (input, { headers }) =>
        arrange({ ...input, _tag: "SaveGroups" }, headers[iconHeader] !== iconVersion),
      SaveGroup: (input, { headers }) =>
        arrange({ ...input, _tag: "SaveGroup" }, headers[iconHeader] !== iconVersion),
      ArrangeGroups: (input) => arrange({ ...input, _tag: "ArrangeGroups" }),
      DeleteGroup: (input) => arrange({ ...input, _tag: "DeleteGroup" }),
      SetAppearance: (input, { headers }) =>
        arrange({ ...input, _tag: "SetAppearance" }, headers[iconHeader] !== iconVersion),
      ListGrants: () =>
        requireOwner.pipe(
          Effect.flatMap(({ owner }) => listGrants(owner)),
          rpcStorage,
        ),
      IssueGrant: (input) =>
        requireOwner.pipe(
          Effect.flatMap((caller) => issueGrant(caller, { ...input, _tag: "IssueGrant" })),
          rpcStorage,
        ),
      Update: (input) =>
        requireOwner.pipe(
          Effect.flatMap((caller) =>
            updateGrant(caller, { ...input, _tag: "Update" }).pipe(
              Effect.ensuring(notify(caller.owner)),
            ),
          ),
          rpcStorage,
        ),
      Revoke: (input) =>
        requireOwner.pipe(
          Effect.flatMap((caller) =>
            revokeGrant(caller, { ...input, _tag: "Revoke" }).pipe(
              Effect.ensuring(notify(caller.owner)),
            ),
          ),
          rpcStorage,
        ),
      ReviewSignIn: (input) =>
        requireOwner.pipe(
          Effect.andThen(currentOrigin),
          Effect.flatMap((origin) => reviewSignIn(input, origin)),
        ),
      ApproveSignIn: (input) =>
        Effect.gen(function* () {
          return yield* approveSignIn(yield* requireOwner, input, yield* currentOrigin);
        }).pipe(rpcStorage),
    });
  }),
);
