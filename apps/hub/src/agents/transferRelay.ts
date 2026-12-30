import { IncomingMessage } from "node:http";

import { NodeHttpServerRequest, NodeWS } from "@effect/platform-node";
import { Context, Effect, Layer, Option } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { MachineStore } from "../machines/machineStore.ts";
import { sentTokenHash } from "../pairing/agentTokens.ts";
import { httpStorage } from "../persistence/storageFailure.ts";

import type { MachineId } from "@fleetfrog/protocol/domain/machine";

const sockets = new NodeWS.WebSocketServer({
  noServer: true,
  clientTracking: false,
  maxPayload: 256 * 1024,
  perMessageDeflate: false,
});

function pair(sender: MachineId, receiver: MachineId) {
  const connections = new Map<MachineId, NodeWS.WebSocket>();

  const close = () => {
    for (const connection of connections.values()) {
      connection.terminate();
    }

    connections.clear();
  };

  return {
    close,
    accepts: (id: MachineId) => (id === sender || id === receiver) && !connections.has(id),
    attach: (id: MachineId, connection: NodeWS.WebSocket) => {
      connections.set(id, connection);

      const end = () => {
        if (connections.get(id) === connection) {
          close();
        }
      };

      connection.once("error", end);
      connection.once("close", end);
      connection.pause();
      const other = connections.get(id === sender ? receiver : sender);

      if (!other) {
        return;
      }

      const a = NodeWS.createWebSocketStream(connection);
      const b = NodeWS.createWebSocketStream(other);
      a.on("error", end);
      b.on("error", end);
      a.pipe(b);
      b.pipe(a);
      connection.resume();
      other.resume();
    },
  };
}

export class TransferRelay extends Context.Service<
  TransferRelay,
  {
    readonly open: (id: string, from: MachineId, to: MachineId) => Effect.Effect<() => void>;
    readonly accept: (
      id: string,
      machine: MachineId,
      request: IncomingMessage,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
  }
>()("fleetfrog/TransferRelay") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const transfers = new Map<string, ReturnType<typeof pair>>();
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          for (const relay of transfers.values()) {
            relay.close();
          }
        }),
      );

      return TransferRelay.of({
        open: Effect.fn("TransferRelay.open")((id: string, from: MachineId, to: MachineId) =>
          Effect.sync(() => {
            const relay = pair(from, to);
            transfers.set(id, relay);

            return () => {
              transfers.delete(id);
              relay.close();
            };
          }),
        ),
        accept: Effect.fn("TransferRelay.accept")(
          (id: string, machine: MachineId, request: IncomingMessage) =>
            Effect.callback<HttpServerResponse.HttpServerResponse>((resume) => {
              const relay = transfers.get(id);
              const { socket } = request;

              if (!relay?.accepts(machine) || socket.destroyed) {
                resume(Effect.succeed(HttpServerResponse.empty({ status: 403 })));

                return Effect.void;
              }

              socket.once("close", () => resume(Effect.succeed(HttpServerResponse.empty())));
              sockets.handleUpgrade(request, socket, Buffer.alloc(0), (ws) =>
                relay.attach(machine, ws),
              );

              return Effect.sync(() => {
                socket.destroy();
              });
            }),
        ),
      });
    }),
  );
}

export const transferRoute = HttpRouter.add(
  "GET",
  "/transfer",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const raw = NodeHttpServerRequest.toIncomingMessage(request);
    const hash = sentTokenHash(request.headers);
    const id = request.headers["x-fleetfrog-transfer"];

    if (!id || Option.isNone(hash) || !(raw instanceof IncomingMessage)) {
      return HttpServerResponse.empty({ status: 401 });
    }

    const machine = yield* MachineStore.use((store) => store.findIdByTokenHash(hash.value));

    if (Option.isNone(machine)) {
      return HttpServerResponse.empty({ status: 401 });
    }

    return yield* TransferRelay.use((relay) => relay.accept(id, machine.value, raw));
  }).pipe(httpStorage),
);
