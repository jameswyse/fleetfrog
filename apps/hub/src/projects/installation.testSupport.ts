import { randomUUID } from "node:crypto";

import { NodeFileSystem, NodeHttpServer } from "@effect/platform-node";
import { Context, DateTime, Effect, FileSystem, Layer, Redacted, Schema, Scope } from "effect";
import { McpClient, McpProtocol } from "effect/ai";
import { HttpRouter, HttpServer } from "effect/http";
import { ChildProcess } from "effect/process";
import { assert } from "ubqtest";

import { makeClient, clientPath, type Client } from "@fleetfrog/protocol/dashboard/clientApi";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { Email } from "@fleetfrog/protocol/domain/user";

import { AuthRoutes } from "../auth/authRoutes.ts";
import { AuthSettingsStore } from "../auth/authSettingsStore.ts";
import { DashboardSessions, sessionCookie } from "../auth/dashboardSessions.ts";
import { UserStore } from "../auth/userStore.ts";
import { CheckoutStore } from "../catalogue/checkoutStore.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { demoMachines } from "../demo/demoFleetData.ts";
import { machineInfo } from "../demo/demoWorld.ts";
import { HistoryIngest } from "../history/ingest.ts";
import { StoredServices } from "../hubServices.ts";
import { MachineStore } from "../machines/machineStore.ts";
import { TestDatabase } from "../persistence/testDatabase.ts";
import { testHubConfig } from "../testHubConfig.ts";
import { ClientServer } from "./clientServer.ts";
import { configuredStore } from "./store.ts";

import type { GrantChange } from "@fleetfrog/protocol/dashboard/clientGrants";
import type { ProjectCommand } from "@fleetfrog/protocol/projects";

export const cliPath = "../cli/dist/fleetfrog-cli.mjs";

export const connect = Effect.fnUntraced(function* (env: Record<string, string>) {
  const transportScope = yield* Scope.fork(yield* Scope.Scope, "parallel");

  const transport = yield* McpClient.stdio({
    command: ChildProcess.make(process.execPath, [cliPath, "mcp"], { env }),
    protocol: McpProtocol.v2025_11_25,
  }).pipe(Scope.provide(transportScope));

  return yield* McpClient.make({ name: "test", version: "1" }).pipe(
    Effect.provideService(McpClient.Transport, transport),
  );
});

export function execute(client: Client, { _tag, ...payload }: ProjectCommand) {
  return client(_tag, payload);
}

const reply = Schema.fromJsonString(
  Schema.Struct({
    _tag: Schema.Literal("Exit"),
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

function* serveInstallation(store: typeof configuredStore) {
  const fs = yield* FileSystem.FileSystem;
  const dataDirectory = yield* fs.makeTempDirectoryScoped();
  const database = Layer.succeedContext(yield* Layer.build(TestDatabase));

  yield* AuthSettingsStore.use((auth) =>
    auth.update((settings) => ({ ...settings, passwords: true })),
  ).pipe(
    Effect.provide(
      AuthSettingsStore.layer.pipe(Layer.provide(database), Layer.provide(testHubConfig())),
    ),
  );

  const context = yield* Layer.build(
    HttpRouter.serve(Layer.merge(ClientServer, AuthRoutes), { disableLogger: true }).pipe(
      Layer.provideMerge(NodeHttpServer.layerTest),
      Layer.provideMerge(StoredServices.pipe(Layer.provideMerge(store))),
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
    const { exit } = yield* Schema.decodeUnknownEffect(reply)(wire);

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
    access: "read" | "edit" | Extract<GrantChange, { _tag: "IssueReader" }>,
  ) {
    const owner = yield* makeClient({ url, headers: { cookie } });

    const { id, token } = yield* typeof access === "string"
      ? owner("IssueGrant", { access })
      : owner("IssueReader", { id: access.id, label: access.label, projects: access.projects });

    return {
      id,
      env: { FLEETFROG_HUB_URL: url, FLEETFROG_PROJECTS_TOKEN: Redacted.value(token) },
      client: yield* makeClient({
        url,
        headers: { authorization: "Bearer " + Redacted.value(token) },
      }),
    };
  });

  return {
    url,
    database,
    grant,
    rpc,
    post,
    feed: Context.get(context, FleetFeed),
    signIn,
    users,
    sessions,
    history: Context.get(context, HistoryIngest),
    machines: Context.get(context, MachineStore),
    checkouts: Context.get(context, CheckoutStore),
  };
}

export const installationWithStore = Effect.fnUntraced(
  serveInstallation,
  Effect.provide(NodeFileSystem.layer),
);

export const installation = installationWithStore(configuredStore);

export const machineInstallation = Effect.fnUntraced(function* (store: typeof configuredStore) {
  const hub = yield* installationWithStore(store);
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
    checkouts
      .replace({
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
      })
      .pipe(Effect.andThen(hub.feed.invalidate));

  return { ...hub, scan, now, machineId };
});

export const installationWithMachine = machineInstallation(configuredStore);
