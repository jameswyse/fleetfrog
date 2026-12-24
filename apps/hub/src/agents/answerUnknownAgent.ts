import assert from "node:assert/strict";
import { IncomingMessage } from "node:http";

import { NodeHttpServerRequest, NodeWS } from "@effect/platform-node";
import { Duration, Effect, Option, Schema } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { RpcMessage } from "effect/rpc";

import { Unauthorised } from "@fleetfrog/protocol/agent/rpcs";

const maximumMessageBytes = 64 * 1024;
const longestConnection = Duration.minutes(5);

const unknownAgents = new NodeWS.WebSocketServer({
  noServer: true,
  clientTracking: false,
  maxPayload: maximumMessageBytes,
});

const AgentMessage = Schema.TaggedUnion({
  Ping: {},
  Request: { id: Schema.Union([Schema.String, Schema.Finite]) },
});

const decodeMessage = Schema.decodeUnknownOption(Schema.fromJsonString(AgentMessage));

const unauthorised = Schema.encodeSync(Unauthorised)(new Unauthorised());

const answer = AgentMessage.match({
  Ping: () => RpcMessage.constPong,
  Request: ({ id }): RpcMessage.ResponseExitEncoded => ({
    _tag: "Exit",
    requestId: id,
    exit: { _tag: "Failure", cause: [{ _tag: "Fail", error: unauthorised }] },
  }),
});

export const answerUnknownAgent = Effect.gen(function* () {
  const request = NodeHttpServerRequest.toIncomingMessage(
    yield* HttpServerRequest.HttpServerRequest,
  );

  assert(request instanceof IncomingMessage);

  const { socket } = request;

  yield* Effect.callback<void>((resume) => {
    if (socket.destroyed) {
      resume(Effect.void);

      return;
    }

    socket.once("close", () => resume(Effect.void));

    unknownAgents.handleUpgrade(request, socket, Buffer.alloc(0), (connection) => {
      const deadline = setTimeout(
        () => connection.terminate(),
        Duration.toMillis(longestConnection),
      );

      connection.on("close", () => clearTimeout(deadline));
      connection.on("error", () => connection.terminate());
      connection.on("message", (data) => {
        const message = Buffer.isBuffer(data) ? decodeMessage(data.toString()) : Option.none();

        if (Option.isNone(message) || connection.bufferedAmount > maximumMessageBytes) {
          connection.terminate();
        } else {
          connection.send(JSON.stringify(answer(message.value)));
        }
      });
    });
  });

  return HttpServerResponse.empty();
});
