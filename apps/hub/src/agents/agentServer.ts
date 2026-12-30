import { createServer as createHttpServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";

import { ByteSize, Effect, Layer, Option } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { RpcSerialization, RpcServer } from "effect/rpc";

import { AgentRpcs } from "@fleetfrog/protocol/agent/rpcs";
import { PairingRpcs } from "@fleetfrog/protocol/pairing/rpcs";

import { bodyLimit } from "../http/bodyLimit.ts";
import { nodeServer } from "../http/nodeServer.ts";
import { HubConfig } from "../hubConfig.ts";
import { withConnectionTiming } from "../hubTracing.ts";
import { MachineStore } from "../machines/machineStore.ts";
import { AgentCertificate } from "../pairing/agentCertificate.ts";
import { sentTokenHash } from "../pairing/agentTokens.ts";
import { PairingHandlers } from "../pairing/pairingHandlers.ts";
import { httpStorage } from "../persistence/storageFailure.ts";
import { AgentAuthenticationLive } from "./agentAuthenticationLive.ts";
import { AgentHandlers } from "./agentHandlers.ts";
import { agentSerialization } from "./agentSerialization.ts";
import { answerUnknownAgent } from "./answerUnknownAgent.ts";
import { transferRoute } from "./transferRelay.ts";

const maximumBodyBytes = ByteSize.kibibytes(64);
const maximumMessageBytes = 64 * 1024 * 1024;

const agentProtocol = Layer.effect(RpcServer.Protocol)(
  Effect.gen(function* () {
    const { protocol, httpEffect } = yield* RpcServer.makeProtocolWithHttpEffectWebsocket;
    const router = yield* HttpRouter.HttpRouter;
    const machines = yield* MachineStore;

    yield* router.add(
      "GET",
      "/agent",
      Effect.gen(function* () {
        const { headers } = yield* HttpServerRequest.HttpServerRequest;
        const tokenHash = sentTokenHash(headers);

        if (Option.isNone(tokenHash)) {
          return HttpServerResponse.text("Pair this machine first.", { status: 401 });
        }

        const machineId = yield* machines.findIdByTokenHash(tokenHash.value);

        return yield* Option.isNone(machineId) ? answerUnknownAgent : httpEffect;
      }).pipe(httpStorage),
    );

    return protocol;
  }),
).pipe(Layer.provide(Layer.succeed(RpcSerialization.RpcSerialization)(agentSerialization)));

export const AgentRoutes = Layer.mergeAll(
  transferRoute,
  RpcServer.layerHttp({ group: PairingRpcs, path: "/pair", protocol: "http" }),
  RpcServer.layer(AgentRpcs, { disableFatalDefects: true }).pipe(Layer.provide(agentProtocol)),
  bodyLimit(maximumBodyBytes),
).pipe(
  Layer.provide([
    PairingHandlers,
    AgentHandlers,
    AgentAuthenticationLive,
    RpcSerialization.layerJson,
  ]),
);

export const AgentServer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* HubConfig;
    const { tls } = yield* AgentCertificate;

    const server =
      tls === null
        ? createHttpServer()
        : createHttpsServer({ cert: tls.certificatePem, key: tls.privateKeyPem });

    return HttpRouter.serve(AgentRoutes, {
      disableLogger: true,
      middleware: withConnectionTiming,
      disableListenLog: true,
    }).pipe(
      Layer.provide(
        nodeServer(server, {
          port: config.agentPort,
          host: config.host ?? undefined,
          websocket: { maxPayload: maximumMessageBytes },
        }),
      ),
    );
  }),
);
