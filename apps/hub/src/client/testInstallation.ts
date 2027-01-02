import { randomUUID } from "node:crypto";
import path from "node:path";

import { NodeFileSystem, NodeHttpServer } from "@effect/platform-node";
import {
  Context,
  DateTime,
  Effect,
  FileSystem,
  Layer,
  Option,
  Redacted,
  Schema,
  Stream,
  SubscriptionRef,
} from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { RpcTest } from "effect/rpc";
import { SqlClient } from "effect/sql";
import { assert } from "ubqtest";

import { AgentRpcs } from "@fleetfrog/protocol/agent/rpcs";
import { makeClient, clientPath, type Client } from "@fleetfrog/protocol/dashboard/clientApi";
import { activityPageSize, DashboardRpcs } from "@fleetfrog/protocol/dashboard/rpcs";
import { everyActivity } from "@fleetfrog/protocol/domain/activity";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { Email } from "@fleetfrog/protocol/domain/user";
import { PairingRpcs } from "@fleetfrog/protocol/pairing/rpcs";

import { AgentAuthenticationLive } from "../agents/agentAuthenticationLive.ts";
import { AgentHandlers } from "../agents/agentHandlers.ts";
import { AgentRoutes } from "../agents/agentServer.ts";
import { AgentSessions } from "../agents/agentSessions.ts";
import { AgentUpdates } from "../agents/agentUpdates.ts";
import { LibraryFolderRequests } from "../agents/libraryFolderRequests.ts";
import { Alerts } from "../alerts/alerts.ts";
import { checkForAlerts } from "../alerts/keepAlertsCurrent.ts";
import { AuthRoutes } from "../auth/authRoutes.ts";
import { AuthSettingsStore } from "../auth/authSettingsStore.ts";
import { DashboardAuthenticationLive } from "../auth/dashboardAuthenticationLive.ts";
import { DashboardSessions } from "../auth/dashboardSessions.ts";
import { UserStore } from "../auth/userStore.ts";
import { BucketBackups } from "../backups/bucketBackups.ts";
import { CheckoutStore } from "../catalogue/checkoutStore.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { DashboardHandlers } from "../dashboard/dashboardHandlers.ts";
import { DashboardSocket } from "../dashboard/dashboardSocket.ts";
import { demoMachines } from "../demo/demoFleetData.ts";
import { machineInfo } from "../demo/demoWorld.ts";
import { keepReadingGithub } from "../github/keepReadingGithub.ts";
import { CallPreparer } from "../history/activity/callPreparer.ts";
import { CopyFinder } from "../history/copies/copyFinder.ts";
import { HistoryIngest } from "../history/historyIngest.ts";
import { TranscriptReplacer } from "../history/replacements/transcriptReplacer.ts";
import { SaveWriters } from "../history/saveWriters.ts";
import { SessionDescriber } from "../history/sessionDescriber.ts";
import { StoredServices } from "../hubServices.ts";
import { LibraryUpkeep } from "../library/libraryUpkeep.ts";
import { MachineStore } from "../machines/machineStore.ts";
import { issueAgentToken } from "../pairing/agentTokens.ts";
import { BrowserPairingRoutes } from "../pairing/browserPairingRoutes.ts";
import { PairingHandlers } from "../pairing/pairingHandlers.ts";
import { TestDatabase } from "../persistence/testDatabase.ts";
import { configuredStore, ProjectStore } from "../projects/projectStore.ts";
import { keepReadingSandboxes } from "../sandboxes/keepReadingSandboxes.ts";
import { SandboxConnections } from "../sandboxes/sandboxConnections.ts";
import { LibrarySettingsStore } from "../settings/librarySettingsStore.ts";
import { checkOldestSource } from "../skills/import/checkSources.ts";
import { keepReadingTailscale } from "../tailscale/keepReadingTailscale.ts";
import { testHubConfig } from "../testHubConfig.ts";
import { UsageCounter } from "../usage/usageCounter.ts";
import { ClientServer } from "./clientServer.ts";

import type { ChangeTopic } from "@fleetfrog/protocol/dashboard/changeTopic";
import type { ClientGrant, ProjectSelection } from "@fleetfrog/protocol/dashboard/clientGrants";
import type { ActivityFilter } from "@fleetfrog/protocol/domain/activity";
import type { Checkout } from "@fleetfrog/protocol/domain/checkout";
import type { Role } from "@fleetfrog/protocol/domain/user";
import type { ProjectCommand } from "@fleetfrog/protocol/projects";

import type { HubConfig } from "../hubConfig.ts";

export function execute(client: Client, { _tag, ...payload }: ProjectCommand) {
  return client(_tag, payload);
}

const reply = Schema.fromJsonString(
  Schema.TaggedStruct("Exit", {
    exit: Schema.TaggedUnion({
      Success: { value: Schema.Unknown },
      Failure: {
        cause: Schema.NonEmptyArray(
          Schema.TaggedUnion({
            Fail: { error: Schema.Struct({ _tag: Schema.String }) },
            Die: { defect: Schema.Unknown },
          }),
        ),
      },
    }),
  }),
);

function* serveInstallation(
  store: typeof configuredStore,
  authModeOverride: HubConfig["Service"]["authModeOverride"] = null,
) {
  const fs = yield* FileSystem.FileSystem;
  const dataDirectory = yield* fs.makeTempDirectoryScoped();
  const libraryDirectory = path.join(dataDirectory, "library");

  const backupFolder = {
    directory: path.join(dataDirectory, "backups"),
    mounts: path.join(dataDirectory, "mountinfo"),
  };

  const database = Layer.succeedContext(yield* Layer.build(TestDatabase));

  yield* AuthSettingsStore.use((auth) =>
    auth.update((settings) => ({ ...settings, passwords: true })),
  ).pipe(
    Effect.provide(
      AuthSettingsStore.layer.pipe(Layer.provide(database), Layer.provide(testHubConfig())),
    ),
  );

  const context = yield* Layer.build(
    HttpRouter.serve(
      Layer.mergeAll(ClientServer, DashboardSocket, AuthRoutes, BrowserPairingRoutes),
      { disableLogger: true },
    ).pipe(
      Layer.provideMerge(NodeHttpServer.layerTest),
      Layer.provideMerge(StoredServices.pipe(Layer.provideMerge(store))),
      Layer.provideMerge(database),
      Layer.provideMerge(
        testHubConfig({
          backupFolder,
          dataDirectory,
          libraryDirectory,
          projects: "memory",
          authModeOverride,
        }),
      ),
    ),
  );

  const url = HttpServer.formatAddress(Context.get(context, HttpServer.HttpServer).address);
  const users = Context.get(context, UserStore);
  const sessions = Context.get(context, DashboardSessions);

  const signIn = Effect.fnUntraced(function* (name: string, role: Role = "admin") {
    const user = yield* users.create({
      email: Email.make(`${name}@example.test`),
      displayName: name,
      passwordHash: null,
      role,
    });

    return `${sessions.cookie}=${yield* sessions.start(user.id)}`;
  });

  const handlers = yield* Layer.build(
    Layer.mergeAll(
      DashboardHandlers,
      DashboardAuthenticationLive,
      PairingHandlers,
      AgentHandlers,
      AgentAuthenticationLive,
    ),
  ).pipe(Effect.provideContext(context));

  const dashboard = yield* RpcTest.makeClient(DashboardRpcs).pipe(Effect.provideContext(handlers));
  const pairing = yield* RpcTest.makeClient(PairingRpcs).pipe(Effect.provideContext(handlers));
  const agent = yield* RpcTest.makeClient(AgentRpcs).pipe(Effect.provideContext(handlers));

  const readActivity = (
    cookie: string,
    {
      filter,
      limit = activityPageSize,
      before,
    }: { filter?: Partial<ActivityFilter>; limit?: number; before?: DateTime.Utc } = {},
  ) =>
    dashboard
      .WatchActivity(
        { filter: { ...everyActivity, ...filter }, limit, ...(before && { before }) },
        { headers: { cookie } },
      )
      .pipe(Stream.runHead, Effect.map(Option.getOrThrow));

  const post = (route: string, cookie: string, body: unknown, owner?: string) =>
    Effect.promise((signal) =>
      fetch(url + route, {
        method: "POST",
        headers: {
          cookie,
          ...(owner && { "x-fleetfrog-owner": owner }),
          "content-type": "application/json",
        },
        signal,
        body: JSON.stringify(body),
      }),
    );

  const rpc = Effect.fnUntraced(function* (
    cookie: string,
    input: unknown,
    owner?: string,
    authorization?: string,
  ) {
    const { _tag: tag, ...payload } = yield* Schema.decodeUnknownEffect(
      Schema.StructWithRest(Schema.Struct({ _tag: Schema.String }), [
        Schema.Record(Schema.String, Schema.Unknown),
      ]),
    )(input);

    const response = yield* Effect.promise((signal) =>
      fetch(url + clientPath, {
        method: "POST",
        headers: {
          cookie,
          ...(owner && { "x-fleetfrog-owner": owner }),
          ...(authorization && { authorization }),
          "content-type": "application/x-ndjson",
        },
        signal,
        body: JSON.stringify({ _tag: "Request", id: "1", tag, payload, headers: [] }) + "\n",
      }),
    );

    const wire = yield* Effect.promise(() => response.text());
    const { exit } = yield* Schema.decodeEffect(reply)(wire);

    const outcome =
      exit._tag === "Success"
        ? "Success"
        : exit.cause[0]._tag === "Fail"
          ? exit.cause[0].error._tag
          : "Defect";

    return {
      outcome,
      wire,
      value: exit._tag === "Success" ? exit.value : undefined,
      headers: response.headers,
    };
  });

  const grant = Effect.fnUntraced(function* (
    cookie: string,
    access: ClientGrant["access"],
    projects: ProjectSelection = "all",
  ) {
    const owner = yield* makeClient({ url, headers: { cookie } });

    const { id, token } = yield* owner("IssueGrant", {
      id: randomUUID(),
      label: "Test client",
      access,
      projects,
    });

    return {
      id,
      env: { FLEETFROG_HUB_URL: url, FLEETFROG_TOKEN: Redacted.value(token) },
      client: yield* makeClient({
        url,
        headers: { authorization: "Bearer " + Redacted.value(token) },
      }),
    };
  });

  const openPage = Effect.fnUntraced(function* (cookie: string) {
    const heard = yield* SubscriptionRef.make<ReadonlyArray<ChangeTopic>>([]);

    const hears = Effect.fnUntraced(function* <E, R>(
      topic: ChangeTopic,
      change: Effect.Effect<unknown, E, R>,
    ) {
      const { length } = yield* SubscriptionRef.get(heard);
      yield* change;

      yield* SubscriptionRef.changes(heard).pipe(
        Stream.filter((all) => all.slice(length).includes(topic)),
        Stream.runHead,
        Effect.timeout("5 seconds"),
      );
    });

    yield* hears(
      "repositoryLayout",
      dashboard.WatchChanges(undefined, { headers: { cookie } }).pipe(
        Stream.runForEach((topics) => SubscriptionRef.update(heard, (all) => [...all, ...topics])),
        Effect.forkScoped,
      ),
    );

    return { hears, heard: SubscriptionRef.get(heard) };
  });

  const setSessionAccess = Effect.fnUntraced(function* (
    cookie: string,
    id: string,
    historyRead: boolean,
  ) {
    const owner = yield* makeClient({ url, headers: { cookie } });
    const grants = yield* owner("ListGrants", {});
    const current = grants.find((candidate) => candidate.id === id);
    assert(current);
    const { revision, projects, label } = current;

    yield* owner("Update", { id, revision, projects, historyRead, label: label ?? "Test client" });
  });

  const alerts = Context.get(context, Alerts);

  const checkAlerts = Effect.fnUntraced(function* (
    hubStartedAt: DateTime.Utc = DateTime.makeUnsafe(0),
  ) {
    yield* checkForAlerts(hubStartedAt);

    return yield* alerts.current({ role: "admin", signedIn: true });
  }, Effect.provideContext(context));

  const serveAgents = Layer.build(
    Layer.fresh(
      HttpRouter.serve(AgentRoutes, { disableLogger: true }).pipe(
        Layer.provideMerge(NodeHttpServer.layerTest),
      ),
    ),
  ).pipe(
    Effect.map((server) =>
      HttpServer.formatAddress(Context.get(server, HttpServer.HttpServer).address),
    ),
    Effect.provideContext(Context.omit(HttpServer.HttpServer)(context)),
  );

  return {
    url,
    serveAgents,
    database,
    sql: Context.get(context, SqlClient.SqlClient),
    keepReadingGithub: keepReadingGithub.pipe(Effect.provideContext(context)),
    checkOldestSkillSource: checkOldestSource.pipe(Effect.provideContext(context)),
    keepReadingTailscale: keepReadingTailscale.pipe(Effect.provideContext(context)),
    keepReadingSandboxes: keepReadingSandboxes.pipe(Effect.provideContext(context)),
    alerts,
    checkAlerts,
    grant,
    setSessionAccess,
    rpc,
    post,
    dashboard,
    openPage,
    pairing,
    agent,
    readActivity,
    auth: Context.get(context, AuthSettingsStore),
    feed: Context.get(context, FleetFeed),
    projectStore: Context.get(context, ProjectStore),
    signIn,
    users,
    sessions,
    libraryDirectory,
    backupFolder,
    backups: Context.get(context, BucketBackups),
    librarySettings: Context.get(context, LibrarySettingsStore),
    libraryUpkeep: Context.get(context, LibraryUpkeep),
    history: Context.get(context, HistoryIngest),
    describer: Context.get(context, SessionDescriber),
    callPreparer: Context.get(context, CallPreparer),
    copyFinder: Context.get(context, CopyFinder),
    saveWriters: Context.get(context, SaveWriters),
    transcriptReplacer: Context.get(context, TranscriptReplacer),
    usageCounter: Context.get(context, UsageCounter),
    machines: Context.get(context, MachineStore),
    agents: Context.get(context, AgentSessions),
    libraryFolders: Context.get(context, LibraryFolderRequests),
    updates: Context.get(context, AgentUpdates),
    checkouts: Context.get(context, CheckoutStore),
    sandboxes: Context.get(context, SandboxConnections),
  };
}

export const installationWithStore = Effect.fnUntraced(
  serveInstallation,
  Effect.provide(NodeFileSystem.layer),
);

export const installation = installationWithStore(configuredStore);

export const openInstallation = installationWithStore(configuredStore, "none");

export const machineInstallation = Effect.fnUntraced(function* (store: typeof configuredStore) {
  const hub = yield* installationWithStore(store);
  const { machines, checkouts } = hub;
  const now = yield* DateTime.now;
  const [machine] = demoMachines;
  assert(machine);

  const addMachine = Effect.gen(function* () {
    const id = MachineId.make(randomUUID());
    const { token, tokenHash } = issueAgentToken();
    yield* machines.create({
      owner: null,
      purpose: null,
      features: { repositories: true, sessions: true },
      id,
      tokenHash,
      info: machineInfo(machine, now, "1.0.0"),
      pairedAt: now,
      discoveryRoots: [],
    });

    return { machineId: id, token };
  });

  const { machineId, token } = yield* addMachine;

  const scan = (
    repository: string,
    placement: "Repositories" | "Archive" = "Repositories",
    github: Checkout["github"] = null,
  ) =>
    checkouts
      .replace({
        machineId,
        checkouts: [
          {
            identity: { _tag: "Remote", host: "example.test", path: repository },
            directoryName: "backend",
            path: "/private-path/backend",
            originUrl: null,
            worktree: { _tag: "Main" },
            placement:
              placement === "Repositories"
                ? { _tag: "Repositories" }
                : { _tag: "Archive", originalPath: null, archivedAt: null },
            github,
            scannedAt: now,
            status: { _tag: "Failed", message: "Unreadable" },
          },
        ],
      })
      .pipe(Effect.andThen(hub.feed.invalidate));

  return {
    ...hub,
    scan,
    now,
    addMachine,
    machineId,
    token,
    asMachine: { headers: { authorization: `Bearer ${token}` } },
  };
});

export const installationWithMachine = machineInstallation(configuredStore);
