import { DateTime, Effect, Layer, Logger, Stream, SubscriptionRef } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { RpcSerialization, RpcServer, RpcTest } from "effect/rpc";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { AgentRpcs } from "@fleetfrog/protocol/agent/rpcs";
import { DashboardRpcs } from "@fleetfrog/protocol/dashboard/rpcs";
import { PairingRpcs } from "@fleetfrog/protocol/pairing/rpcs";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { AgentAuthenticationLive } from "./agents/agentAuthentication.ts";
import { AgentHandlers } from "./agents/agentHandlers.ts";
import { AgentSessions } from "./agents/agentSessions.ts";
import { AuthRoutes } from "./auth/authRoutes.ts";
import { AuthSettingsStore } from "./auth/authSettingsStore.ts";
import { DashboardAuthenticationLive } from "./auth/dashboardAuthentication.ts";
import { DashboardHandlers } from "./dashboard/dashboardHandlers.ts";
import { demoMachines } from "./demo/demoFleetData.ts";
import { machineInfo } from "./demo/demoWorld.ts";
import { HubServices } from "./hubServices.ts";
import { MachineStore } from "./machines/machineStore.ts";
import { PairingHandlers } from "./pairing/pairingHandlers.ts";
import { CleanupStore } from "./settings/cleanupStore.ts";
import { testHubConfig } from "./testHubConfig.ts";

const services = Layer.mergeAll(
  RpcSerialization.layerJson,
  PairingHandlers,
  AgentHandlers,
  AgentAuthenticationLive,
  DashboardHandlers,
  DashboardAuthenticationLive,
).pipe(Layer.provideMerge(HubServices), Layer.provideMerge(testHubConfig({ demo: true })));

test(
  "database failures are logged without input and are distinct from rejected credentials",
  liveEffect(() => {
    const logs: string[] = [];
    const logger = Logger.layer([Logger.map(Logger.formatJson, (line) => logs.push(line))]);

    const checkLog = (tag = "SqlError") => {
      const entries = logs.splice(0).join("");
      assert(entries.includes(tag));
      assert(!entries.includes("private-"));
    };

    return Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const dashboard = yield* RpcServer.toHttpEffect(DashboardRpcs);
      const agent = yield* RpcServer.toHttpEffect(AgentRpcs);
      const http = yield* HttpRouter.toHttpEffect(AuthRoutes);

      const checkFailure = Effect.fnUntraced(function* (
        handler: typeof dashboard,
        tag: string,
        payload: unknown,
        headers: Record<string, string> = {},
      ) {
        const response = yield* handler.pipe(
          Effect.provideService(
            HttpServerRequest.HttpServerRequest,
            HttpServerRequest.fromWeb(
              new Request("http://hub/", {
                method: "POST",
                headers: { "content-type": "application/json", ...headers },
                body: JSON.stringify({ _tag: "Request", id: "1", tag, payload, headers: [] }),
              }),
            ),
          ),
        );

        const body = yield* Effect.promise(() => HttpServerResponse.toWeb(response).text());
        assert.deepEqual(JSON.parse(body), [
          {
            _tag: "Exit",
            requestId: "1",
            exit: {
              _tag: "Failure",
              cause: [{ _tag: "Fail", error: { _tag: "StorageUnavailable" } }],
            },
          },
        ]);
      });

      yield* sql`alter table users add constraint reject_name check (display_name <> 'private-name')`;
      yield* checkFailure(dashboard, "CreateUser", {
        email: "private-owner@example.com",
        displayName: "private-name",
        password: null,
        role: "admin",
      });
      checkLog();

      yield* sql`alter table machines rename to private_machines`;
      yield* checkFailure(agent, "Heartbeat", null, { authorization: "Bearer private-agent" });
      checkLog();

      yield* AuthSettingsStore.use((auth) =>
        auth.update((settings) => ({ ...settings, passwords: true })),
      );
      yield* sql`alter table users rename to private_users`;

      const login = () =>
        http.pipe(
          Effect.provideService(
            HttpServerRequest.HttpServerRequest,
            HttpServerRequest.fromWeb(
              new Request("http://hub/auth/login", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  email: "private-user@example.com",
                  password: "private-password",
                }),
              }),
            ),
          ),
        );

      for (let attempt = 0; attempt < 5; attempt++) {
        const response = yield* login();
        assert.equal(response.status, 503);
        const body = yield* Effect.promise(() => HttpServerResponse.toWeb(response).text());
        assert(!body.includes("private-"));
      }

      checkLog();

      yield* sql`alter table private_users rename to users`;
      assert.equal((yield* login()).status, 401);

      yield* sql`update settings set auth_json = 'private-malformed-row'`;
      yield* checkFailure(dashboard, "CreatePairingOffer", null);
      checkLog("SchemaError");
    }).pipe(Effect.provide([services, logger]));
  }),
);

const pairingInput = Effect.gen(function* () {
  const dashboard = yield* RpcTest.makeClient(DashboardRpcs);
  const { code } = yield* dashboard.CreatePairingOffer();
  const [machine] = demoMachines;
  assert(machine);

  return { code, info: machineInfo(machine, yield* DateTime.now, "1.0.0"), suggestedRoots: [] };
});

test(
  "a failed pairing leaves no machine without credentials",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const pairing = yield* RpcTest.makeClient(PairingRpcs);
      const input = yield* pairingInput;

      yield* sql`alter table hub_events rename to offline_events`;
      const error = yield* pairing.Pair(input).pipe(Effect.flip);
      assert.equal(error._tag, "StorageUnavailable");
      assert.deepEqual(yield* MachineStore.use((store) => store.all), []);
      assert.equal((yield* pairing.Pair(input).pipe(Effect.flip))._tag, "InvalidPairingCode");
    }).pipe(Effect.provide(services)),
  ),
);

test(
  "a machine change can be retried if its activity could not be recorded",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const dashboard = yield* RpcTest.makeClient(DashboardRpcs);
      const pairing = yield* RpcTest.makeClient(PairingRpcs);
      const { machineId } = yield* pairing.Pair(yield* pairingInput);
      const machines = yield* MachineStore;
      yield* sql`alter table hub_events rename to offline_events`;

      const rename = yield* dashboard
        .RenameMachine({ machineId, customName: "Office" })
        .pipe(Effect.flip);

      assert.equal(rename._tag, "StorageUnavailable");
      assert.equal((yield* machines.find(machineId)).customName, null);
      const remove = yield* dashboard.RemoveMachine({ machineId }).pipe(Effect.flip);
      assert.equal(remove._tag, "StorageUnavailable");

      yield* sql`alter table offline_events rename to hub_events`;
      yield* dashboard.RemoveMachine({ machineId });
      assert.deepEqual(yield* machines.all, []);
    }).pipe(Effect.provide(services)),
  ),
);

test(
  "operator warnings omit the contents of agent reports",
  liveEffect(() => {
    const logs: string[] = [];
    const logger = Logger.layer([Logger.map(Logger.formatJson, (line) => logs.push(line))]);

    return Effect.gen(function* () {
      const pairing = yield* RpcTest.makeClient(PairingRpcs);
      const agent = yield* RpcTest.makeClient(AgentRpcs);
      const { token } = yield* pairing.Pair(yield* pairingInput);
      const auth = { headers: { authorization: "Bearer " + token } };
      logs.length = 0;
      yield* agent.Report({ report: { _tag: "private-report" } }, auth);
      yield* agent.ReportUpdateFailure(
        { version: "private-version", message: "private-installer" },
        auth,
      );
      yield* agent.ReportT3CodeUpdate(
        {
          version: "private-version",
          outcome: { _tag: "Failed", message: "private-message" },
        },
        auth,
      );
      yield* agent.Report(
        {
          report: {
            _tag: "ProjectIcons",
            icons: [{ id: "private-id", mediaType: "private-type", base64: "" }],
          },
        },
        auth,
      );
      assert(logs.some((line) => line.includes("WARN")));
      assert(!logs.join("").includes("private-"));
    }).pipe(Effect.provide([services, logger]));
  }),
);

test(
  "a failed settings save leaves the active and stored values unchanged",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const dashboard = yield* RpcTest.makeClient(DashboardRpcs);
      const current = CleanupStore.use(({ settings }) => SubscriptionRef.get(settings));
      const before = yield* current;
      const cleanup = { ignoredBranches: ["private-branch"] };

      yield* sql`alter table hub_events rename to offline_events`;
      const error = yield* dashboard.UpdateCleanup({ cleanup }).pipe(Effect.flip);
      assert.equal(error._tag, "StorageUnavailable");
      assert.deepEqual(yield* current, before);
      assert.deepEqual(
        yield* current.pipe(Effect.provide(CleanupStore.layer, { local: true })),
        before,
      );

      yield* sql`alter table offline_events rename to hub_events`;
      yield* dashboard.UpdateCleanup({ cleanup });
      assert.deepEqual(yield* current, cleanup);
    }).pipe(Effect.provide(services)),
  ),
);

test(
  "a confirmed folder creation survives a failed activity write",
  liveEffect(() => {
    const logs: string[] = [];
    const logger = Logger.layer([Logger.map(Logger.formatJson, (line) => logs.push(line))]);

    return Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const dashboard = yield* RpcTest.makeClient(DashboardRpcs);
      const pairing = yield* RpcTest.makeClient(PairingRpcs);
      const agent = yield* RpcTest.makeClient(AgentRpcs);
      const path = "/private-folder";

      const { machineId, token } = yield* pairing.Pair({
        ...(yield* pairingInput),
        suggestedRoots: [path],
      });

      const sessions = yield* AgentSessions;

      const commands = yield* sessions.connect({
        machineId,
        capabilities: {
          actions: [],
          allowedTiers: ["git"],
          policyReadable: true,
          createsFolders: true,
          updatesItself: false,
          updatesT3Code: false,
          updatesT3CodeApp: false,
        },
      });

      yield* commands.pipe(
        Stream.runForEach((command) =>
          command._tag === "CreateFolder"
            ? agent.ReportFolder(
                { requestId: command.requestId, outcome: { _tag: "Created" } },
                { headers: { authorization: "Bearer " + token } },
              )
            : Effect.void,
        ),
        Effect.forkScoped,
      );

      yield* sql`alter table hub_events rename to offline_events`;
      const outcome = yield* dashboard.CreateProjectFolder({ machineId, path });
      assert.equal(outcome._tag, "Created");
      assert(logs.some((line) => line.includes("SqlError")));
      assert(!logs.join("").includes(path));
    }).pipe(Effect.scoped, Effect.provide([services, logger]));
  }),
);
