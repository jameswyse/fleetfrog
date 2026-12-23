import { ByteSize, Effect, Layer } from "effect";
import {
  HttpIncomingMessage,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { RpcSerialization, RpcServer } from "effect/rpc";

import { clientPath } from "@fleetfrog/protocol/dashboard/clientApi";
import { ClientRpcs } from "@fleetfrog/protocol/dashboard/clientRpcs";

import { HistoryHandlers } from "../history/historyHandlers.ts";
import { isCrossOrigin } from "../http/isCrossOrigin.ts";
import { diagnostic } from "../hubTracing.ts";
import { LibraryHandlers } from "../library/libraryHandlers.ts";
import { LibraryRoutes } from "../library/libraryRoutes.ts";
import { ClientAuthenticationLive } from "./clientAuthenticationLive.ts";
import { HubMcpServer } from "./mcpServer.ts";
import { OAuthRoutes } from "./oauth/oauthRoutes.ts";
import { ProjectHandlers } from "./projectHandlers.ts";

const maximumBodySize = ByteSize.mebibytes(2);

const ClientApi = Layer.effectDiscard(
  Effect.gen(function* () {
    const router = yield* HttpRouter.HttpRouter;

    const serve = yield* RpcServer.toHttpEffect(ClientRpcs, {
      disableFatalDefects: true,
      streamBufferSize: 1,
      onInvalidRequest: () =>
        Effect.annotateCurrentSpan("fleetfrog.outcome", "Invalid").pipe(
          Effect.withSpan("Client.request", diagnostic("historyRequest")),
        ),
    });

    yield* router.add(
      "POST",
      clientPath,
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;

        if (
          isCrossOrigin(request) ||
          request.headers["content-type"]?.split(";")[0] !== "application/x-ndjson"
        ) {
          return HttpServerResponse.empty({ status: 403 });
        }

        return HttpServerResponse.setHeaders(yield* serve, {
          "cache-control": "no-store",
          "x-accel-buffering": "no",
        });
      }).pipe(Effect.provideService(HttpIncomingMessage.MaxBodySize, maximumBodySize)),
    );
  }),
).pipe(
  Layer.merge(LibraryRoutes),
  Layer.provide([
    ProjectHandlers,
    HistoryHandlers,
    LibraryHandlers,
    ClientAuthenticationLive,
    RpcSerialization.layerNdjson,
  ]),
);

export const ClientServer = Layer.mergeAll(ClientApi, HubMcpServer, OAuthRoutes);
