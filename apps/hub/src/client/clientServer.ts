import { ByteSize, Effect, Layer } from "effect";
import {
  HttpIncomingMessage,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { Rpc, RpcSerialization, RpcServer } from "effect/rpc";

import { clientPath } from "@fleetfrog/protocol/dashboard/clientApi";
import { ClientRpcs } from "@fleetfrog/protocol/dashboard/clientRpcs";

import { HistoryHandlers } from "../history/historyHandlers.ts";
import { isCrossOrigin } from "../http/isCrossOrigin.ts";
import { diagnostic } from "../hubTracing.ts";
import { LibraryHandlers } from "../library/libraryHandlers.ts";
import { LibraryRoutes } from "../library/libraryRoutes.ts";
import { LibraryTreeHandlers } from "../library/libraryTreeHandlers.ts";
import { NameHandlers } from "../names/nameHandlers.ts";
import { SkillHandlers } from "../skills/skillHandlers.ts";
import { ActionHandlers } from "./actionHandlers.ts";
import { ClientAuthenticationLive } from "./clientAuthenticationLive.ts";
import { HttpProjectHandlers } from "./httpProjectHandlers.ts";
import { HubMcpServer } from "./mcpServer.ts";
import { OAuthRoutes } from "./oauth/oauthRoutes.ts";

const maximumBodySize = ByteSize.mebibytes(2);

const StrictClientRpcs = ClientRpcs.annotateRpcs(Rpc.ParseOptions, { onExcessProperty: "error" });

const ClientApi = Layer.effectDiscard(
  Effect.gen(function* () {
    const router = yield* HttpRouter.HttpRouter;

    const serve = yield* RpcServer.toHttpEffect(StrictClientRpcs, {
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
    HttpProjectHandlers,
    ActionHandlers,
    HistoryHandlers,
    LibraryHandlers,
    SkillHandlers,
    LibraryTreeHandlers,
    NameHandlers,
    ClientAuthenticationLive,
    RpcSerialization.layerNdjson,
  ]),
);

export const ClientServer = Layer.mergeAll(ClientApi, HubMcpServer, OAuthRoutes);
