import { randomUUID } from "node:crypto";
import { zstdCompressSync } from "node:zlib";

import { NodeHttpServer, NodeWS } from "@effect/platform-node";
import { Context, DateTime, Effect, Layer, Schema } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { assert, test } from "ubqtest";

import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { demoMachines } from "../demo/demoFleetData.ts";
import { machineInfo } from "../demo/demoWorld.ts";
import { StoredServices } from "../hubServices.ts";
import { MachineStore } from "../machines/machineStore.ts";
import { issueAgentToken } from "../pairing/agentTokens.ts";
import { PairingOffers } from "../pairing/pairingOffers.ts";
import { TestDatabase } from "../persistence/testDatabase.ts";
import { configuredStore } from "../projects/projectStore.ts";
import { testHubConfig } from "../testHubConfig.ts";
import { AgentRoutes } from "./agentServer.ts";
import { TransferRelay } from "./transferRelay.ts";

const startHub = Effect.gen(function* () {
  const context = yield* Layer.build(
    HttpRouter.serve(AgentRoutes, { disableLogger: true, disableListenLog: true }).pipe(
      Layer.provideMerge(NodeHttpServer.layerTest),
      Layer.provideMerge(StoredServices),
      Layer.provideMerge(configuredStore),
      Layer.provideMerge(TestDatabase),
      Layer.provide(testHubConfig()),
    ),
  );

  const { address } = Context.get(context, HttpServer.HttpServer);

  return { address: HttpServer.formatAddress(address), context };
});

const pairedMachine = Effect.gen(function* () {
  const machineId = MachineId.make(randomUUID());
  const now = yield* DateTime.now;
  const { token, tokenHash } = issueAgentToken();
  const [spec] = demoMachines;
  assert(spec);

  yield* MachineStore.use((machines) =>
    machines.create({
      id: machineId,
      owner: null,
      purpose: null,
      features: { repositories: true, sessions: true },
      tokenHash,
      info: machineInfo(spec, now, "1.0.0"),
      discoveryRoots: [],
      pairedAt: now,
    }),
  );

  return { machineId, token };
});

type Answer = { readonly _tag: "Message"; readonly message: unknown } | { readonly _tag: "Closed" };

const decodeMessage = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));

const connect = (address: string, token: string, transfer?: string) =>
  Effect.acquireRelease(
    Effect.callback<NodeWS.WebSocket, Error>((resume) => {
      const socket = new NodeWS.WebSocket(address + (transfer ? "/transfer" : "/agent"), {
        headers: {
          authorization: `Bearer ${token}`,
          ...(transfer && { "x-fleetfrog-transfer": transfer }),
        },
      });

      socket.once("open", () => resume(Effect.succeed(socket)));
      socket.once("error", (error) => resume(Effect.fail(error)));
    }),
    (socket) => Effect.sync(() => socket.terminate()),
  );

const ask = (socket: NodeWS.WebSocket, message: unknown) =>
  Effect.callback<Answer>((resume) => {
    socket.removeAllListeners("error").on("error", () => undefined);
    socket.once("close", () => resume(Effect.succeed({ _tag: "Closed" })));
    socket.once("message", (data) => {
      assert(Buffer.isBuffer(data));
      resume(Effect.succeed({ _tag: "Message", message: decodeMessage(data.toString()) }));
    });
    socket.send(Buffer.isBuffer(message) ? message : JSON.stringify(message));
  });

const decodePaired = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Tuple([
      Schema.Struct({
        exit: Schema.Struct({
          value: Schema.Struct({ machineId: MachineId, token: Schema.String }),
        }),
      }),
    ]),
  ),
);

const compress = (message: unknown) => zstdCompressSync(JSON.stringify(message));

const targetVersion = (id: number, headers: ReadonlyArray<unknown> = []) => ({
  _tag: "Request",
  id,
  tag: "TargetVersion",
  payload: null,
  headers,
});

const largeRequest = targetVersion(1, [["padding", "x".repeat(1024 * 1024)]]);

const unauthorised = (requestId: number): Answer => ({
  _tag: "Message",
  message: {
    _tag: "Exit",
    requestId,
    exit: { _tag: "Failure", cause: [{ _tag: "Fail", error: { _tag: "Unauthorised" } }] },
  },
});

test(
  "refuses a connection that sends no token",
  liveEffect(() =>
    Effect.gen(function* () {
      const { address } = yield* startHub;

      const status = yield* Effect.callback<number | undefined>((resume) => {
        const socket = new NodeWS.WebSocket(`${address}/agent`);

        socket.on("error", () => undefined);
        socket.once("unexpected-response", (_, response) => {
          resume(Effect.succeed(response.statusCode));
          socket.terminate();
        });
        socket.once("open", () => {
          resume(Effect.succeed(101));
          socket.terminate();
        });
      });

      assert.equal(status, 401);
    }),
  ),
);

test(
  "answers an agent whose machine was removed, so it stops and asks to be paired again",
  liveEffect(() =>
    Effect.gen(function* () {
      const { address } = yield* startHub;
      const socket = yield* connect(address, issueAgentToken().token);

      assert.deepEqual(yield* ask(socket, { _tag: "Ping" }), {
        _tag: "Message",
        message: { _tag: "Pong" },
      });

      const connecting = {
        _tag: "Request",
        id: 7,
        tag: "Connect",
        payload: { info: {}, capabilities: {} },
        headers: [],
      };

      assert.deepEqual(yield* ask(socket, connecting), unauthorised(7));
      assert.deepEqual(yield* ask(socket, targetVersion(8)), unauthorised(8));
    }),
  ),
);

test(
  "reads a large message only from a paired agent",
  liveEffect(() =>
    Effect.gen(function* () {
      const { address, context } = yield* startHub;
      const { machineId, token } = yield* pairedMachine.pipe(Effect.provide(context));
      const paired = yield* connect(address, token);
      const unknown = yield* connect(address, issueAgentToken().token);

      assert.match(yield* ask(paired, largeRequest), {
        message: { _tag: "Exit", exit: { _tag: "Success" } },
      });
      assert.deepEqual(yield* ask(unknown, largeRequest), { _tag: "Closed" });

      yield* MachineStore.use((machines) => machines.remove(machineId)).pipe(
        Effect.provide(context),
      );

      assert.match(yield* ask(paired, targetVersion(2)), {
        message: { exit: { _tag: "Failure", cause: [{ error: { _tag: "Unauthorised" } }] } },
      });
    }),
  ),
);

test(
  "answers a compressed request, and refuses one it can't read without disturbing any agent",
  liveEffect(() =>
    Effect.gen(function* () {
      const { address, context } = yield* startHub;
      const { token } = yield* pairedMachine.pipe(Effect.provide(context));
      const socket = yield* connect(address, token);
      const other = yield* connect(address, token);
      const answered = { message: { _tag: "Exit", exit: { _tag: "Success" } } };
      const expanding = compress(targetVersion(1, [["padding", "x".repeat(64 * 1024 * 1024)]]));

      assert(expanding.byteLength < 8 * 1024);
      assert.match(yield* ask(socket, compress(largeRequest)), answered);

      for (const unreadable of [
        expanding,
        compress(largeRequest).subarray(0, 60),
        Buffer.from(JSON.stringify(targetVersion(2))),
        Buffer.alloc(0),
        compress([targetVersion(3), targetVersion(4)]),
        compress({ _tag: "Ping" }),
      ]) {
        assert.match(yield* ask(socket, unreadable), { message: { _tag: "Defect" } });
        assert.match(yield* ask(socket, compress(targetVersion(5))), answered);
        assert.match(yield* ask(other, targetVersion(6)), answered);
      }
    }),
  ),
);

test(
  "refuses a pairing request too large to be one",
  liveEffect(() =>
    Effect.gen(function* () {
      const { address } = yield* startHub;

      const response = yield* Effect.promise(() =>
        fetch(`${address}/pair`, { method: "POST", body: "x".repeat(1024 * 1024) }),
      );

      assert.deepEqual([response.status, yield* Effect.promise(() => response.text())], [413, ""]);
    }),
  ),
);

test(
  "the transfer socket only relays bytes between the two paired agents for this transfer",
  liveEffect(() =>
    Effect.gen(function* () {
      const { address, context } = yield* startHub;

      const [a, b, c] = yield* Effect.all([pairedMachine, pairedMachine, pairedMachine]).pipe(
        Effect.provideContext(context),
      );

      const id = randomUUID();
      const stop = yield* Context.get(context, TransferRelay).open(id, a.machineId, b.machineId);

      const refused = Effect.fnUntraced(function* (token: string, transfer: string) {
        const failure = yield* Effect.flip(connect(address, token, transfer));
        assert.match(failure.message, /403/);
      });

      yield* refused(c.token, id);
      yield* refused(a.token, randomUUID());
      const left = yield* connect(address, a.token, id);
      yield* refused(a.token, id);
      const right = yield* connect(address, b.token, id);

      const exchange = (sender: NodeWS.WebSocket, receiver: NodeWS.WebSocket) =>
        Effect.callback<void>((resume) => {
          const data = Buffer.from([0, 128, 255, 0]);
          receiver.once("message", (bytes, binary) =>
            resume(
              Effect.sync(() => {
                assert(binary);
                assert.deepEqual(bytes, data);
              }),
            ),
          );
          sender.send(data);
        }).pipe(Effect.timeout("5 seconds"));

      yield* exchange(left, right);
      yield* exchange(right, left);
      stop();
      yield* refused(b.token, id);
    }),
  ),
);

test(
  "an agent that only pairs, connects, sends heartbeats and reports usage is a complete machine",
  liveEffect(() =>
    Effect.gen(function* () {
      const { address, context } = yield* startHub;

      const { code } = yield* PairingOffers.use((offers) =>
        offers.create({
          kind: "NewMachine",
          createdBy: null,
          settings: { purpose: null, features: { repositories: true, sessions: true } },
        }),
      ).pipe(Effect.provide(context));

      const at = "2026-01-01T00:00:00.000Z";

      const info = {
        hostname: "orchard-pc",
        prettyName: null,
        platform: "windows",
        homeDirectory: "C:\\Users\\kit",
        agentVersion: "1.0.0",
        agentRuntime: "rust",
        githubCli: { _tag: "Unavailable", reason: "" },
        system: {
          os: "Windows 11 Pro",
          model: null,
          kind: null,
          hypervisor: null,
          architecture: "x86_64",
          cpu: { model: "Test processor", cores: 8 },
          memoryBytes: 1000,
          bootedAt: at,
          versions: { git: null },
        },
        supports: [],
      };

      const request = (id: number, tag: string, payload: unknown) => ({
        _tag: "Request",
        id,
        tag,
        payload,
        headers: [],
      });

      const reply = yield* Effect.promise(async () => {
        const response = await fetch(`${address}/pair`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(request(0, "Pair", { code, info, suggestedRoots: [] })),
        });

        return response.text();
      });

      const [
        {
          exit: { value: paired },
        },
      ] = decodePaired(reply);

      const socket = yield* connect(address, paired.token);
      const capabilities = { allowedTiers: [], policyReadable: true, updatesItself: false };
      const succeeded = { message: { _tag: "Exit", exit: { _tag: "Success" } } };

      const usage = {
        cpuUsedShare: 0.25,
        memoryUsedBytes: 400,
        disks: [{ name: "C:", holdsHome: true, totalBytes: 100, freeBytes: 60, purgeableBytes: 0 }],
        sampledAt: at,
      };

      assert.match(yield* ask(socket, request(1, "Connect", { info, capabilities })), {
        message: { _tag: "Chunk", values: [{ _tag: "Configure", collectSessions: [] }] },
      });
      assert.match(yield* ask(socket, request(2, "Heartbeat", null)), succeeded);
      assert.match(yield* ask(socket, request(3, "ReportUsage", { usage })), succeeded);

      const machine = yield* MachineStore.use((machines) => machines.find(paired.machineId)).pipe(
        Effect.provide(context),
      );

      assert.match(machine, {
        info: { platform: "windows", supports: [] },
        features: { repositories: false, sessions: false },
        usage: { cpuUsedShare: 0.25, memoryUsedBytes: 400 },
      });
    }),
  ),
);
