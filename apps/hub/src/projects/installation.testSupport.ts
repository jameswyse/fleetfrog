import { randomUUID } from "node:crypto";

import { NodeFileSystem, NodeHttpServer } from "@effect/platform-node";
import { Context, DateTime, Effect, FileSystem, Layer, Redacted, Schema, Scope } from "effect";
import { McpClient, McpProtocol } from "effect/ai";
import { HttpRouter, HttpServer } from "effect/http";
import { ChildProcess } from "effect/process";
import { assert } from "ubqtest";

import { IssuedGrant } from "@fleetfrog/protocol/dashboard/clientGrants";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { Email } from "@fleetfrog/protocol/domain/user";
import { projectClient } from "@fleetfrog/protocol/projects";

import { AuthRoutes } from "../auth/authRoutes.ts";
import { AuthSettingsStore } from "../auth/authSettingsStore.ts";
import { DashboardSessions, sessionCookie } from "../auth/dashboardSessions.ts";
import { UserStore } from "../auth/userStore.ts";
import { CheckoutStore } from "../catalogue/checkoutStore.ts";
import { demoMachines } from "../demo/demoFleetData.ts";
import { machineInfo } from "../demo/demoWorld.ts";
import { HistoryIngest } from "../history/ingest.ts";
import { StoredServices } from "../hubServices.ts";
import { MachineStore } from "../machines/machineStore.ts";
import { TestDatabase } from "../persistence/testDatabase.ts";
import { IntegrationsStore } from "../settings/integrationsStore.ts";
import { testHubConfig } from "../testHubConfig.ts";
import { ProjectRoutes } from "./routes.ts";

import type { GrantRequest } from "@fleetfrog/protocol/dashboard/clientGrants";

export const connect = Effect.fnUntraced(function* (env: Record<string, string>) {
  const transportScope = yield* Scope.fork(yield* Scope.Scope, "parallel");

  const transport = yield* McpClient.stdio({
    command: ChildProcess.make(process.execPath, ["src/projects/mcp.ts"], { env }),
    protocol: McpProtocol.v2025_11_25,
  }).pipe(Scope.provide(transportScope));

  return yield* McpClient.make({ name: "test", version: "1" }).pipe(
    Effect.provideService(McpClient.Transport, transport),
  );
});

export const installation = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const dataDirectory = yield* fs.makeTempDirectoryScoped();
  const database = Layer.succeedContext(yield* Layer.build(TestDatabase));

  yield* AuthSettingsStore.use((auth) =>
    auth.update((settings) => ({ ...settings, passwords: true })),
  ).pipe(
    Effect.andThen(
      IntegrationsStore.use((store) =>
        store.update({
          t3Code: { enabled: false, discoverProjects: false },
        }),
      ),
    ),
    Effect.provide(
      Layer.merge(AuthSettingsStore.layer, IntegrationsStore.layer).pipe(
        Layer.provide(database),
        Layer.provide(testHubConfig()),
      ),
    ),
  );

  const context = yield* Layer.build(
    HttpRouter.serve(Layer.merge(ProjectRoutes, AuthRoutes), { disableLogger: true }).pipe(
      Layer.provideMerge(NodeHttpServer.layerTest),
      Layer.provideMerge(StoredServices),
      Layer.provide(database),
      Layer.provide(testHubConfig({ dataDirectory, projects: "memory" })),
    ),
  );

  const url = HttpServer.formatAddress(Context.get(context, HttpServer.HttpServer).address);
  const users = Context.get(context, UserStore);
  const sessions = Context.get(context, DashboardSessions);

  const signIn = Effect.fnUntraced(function* (name: string) {
    const user = yield* users.create({
      email: Email.make(`${name}@example.test`),
      displayName: name,
      passwordHash: null,
      role: "admin",
    });

    return `${sessionCookie}=${yield* sessions.start(user.id)}`;
  });

  const post = (path: string, cookie: string, body: unknown, owner?: string) =>
    Effect.promise((signal) =>
      fetch(url + path, {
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

  const grant = Effect.fnUntraced(function* (
    cookie: string,
    access: "read" | "edit" | Extract<GrantRequest, { _tag: "IssueReader" }>,
  ) {
    const response = yield* post(
      "/rpc/projects/grants",
      cookie,
      typeof access === "string" ? { _tag: "IssueAll", access } : access,
    );

    const { id, token } = yield* Schema.decodeUnknownEffect(IssuedGrant)(
      yield* Effect.promise(() => response.json()),
    );

    return {
      id,
      env: { FLEETFROG_HUB_URL: url, FLEETFROG_PROJECTS_TOKEN: Redacted.value(token) },
      client: projectClient({ url, token }),
    };
  });

  return {
    url,
    database,
    grant,
    post,
    signIn,
    users,
    history: Context.get(context, HistoryIngest),
    machines: Context.get(context, MachineStore),
    checkouts: Context.get(context, CheckoutStore),
  };
}).pipe(Effect.provide(NodeFileSystem.layer));

export const installationWithMachine = Effect.gen(function* () {
  const hub = yield* installation;
  const { machines, checkouts } = hub;
  const machineId = MachineId.make(randomUUID());
  const now = yield* DateTime.now;
  const [machine] = demoMachines;
  assert(machine);
  yield* machines.create({
    id: machineId,
    tokenHash: randomUUID(),
    info: machineInfo(machine, now, "1.0.0"),
    pairedAt: now,
    discoveryRoots: [],
  });

  const scan = (path: string, placement: "Repositories" | "Archive" = "Repositories") =>
    checkouts.replace({
      machineId,
      checkouts: [
        {
          identity: { _tag: "Remote", host: "example.test", path },
          directoryName: "backend",
          path: "/private-path/backend",
          originUrl: null,
          worktree: { _tag: "Main" },
          placement:
            placement === "Repositories"
              ? { _tag: "Repositories" }
              : { _tag: "Archive", originalPath: null, archivedAt: null },
          github: null,
          scannedAt: now,
          status: { _tag: "Failed", message: "Unreadable" },
        },
      ],
    });

  return { ...hub, scan, now, machineId };
});
