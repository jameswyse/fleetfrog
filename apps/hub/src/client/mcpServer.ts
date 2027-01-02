import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

import { Effect, Layer, Option, Schema, SubscriptionRef } from "effect";
import { McpProtocol, McpSchema, McpServer } from "effect/ai";
import {
  Headers,
  HttpEffect,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { RpcTest } from "effect/rpc";

import { clientTools, mcpServer } from "@fleetfrog/client-tools/mcpTools";
import { mcpPath } from "@fleetfrog/protocol/dashboard/clientApi";
import { ClientRpcs } from "@fleetfrog/protocol/dashboard/clientRpcs";

import { checkedRelease } from "../agents/agentRelease.ts";
import { AgentUpdates } from "../agents/agentUpdates.ts";
import { HistoryHandlers } from "../history/historyHandlers.ts";
import { requestOrigin } from "../http/requestOrigin.ts";
import { hubVersion } from "../hubBuild.ts";
import { LibraryHandlers } from "../library/libraryHandlers.ts";
import { LibraryTreeHandlers } from "../library/libraryTreeHandlers.ts";
import { NameHandlers } from "../names/nameHandlers.ts";
import { rpcStorage } from "../persistence/storageFailure.ts";
import { SkillHandlers } from "../skills/skillHandlers.ts";
import { ActionHandlers } from "./actionHandlers.ts";
import { authenticateClient, McpAuthenticationLive } from "./clientAuthenticationLive.ts";
import { mcpResource } from "./mcpResource.ts";
import { challenge } from "./oauth/oauthRoutes.ts";
import { ProjectHandlers } from "./projectHandlers.ts";

import type { SqlClient } from "effect/sql";

import type { ChangeNotices } from "../dashboard/changeNotices.ts";

const sessionHeader = "mcp-session-id";

function sealSessions() {
  const key = randomBytes(32);

  const seal = (session: string, authorization: string) =>
    `${session}.${createHmac("sha256", key).update(`${session}\n${authorization}`).digest("hex")}`;

  const open = (sealed: string, authorization: string) => {
    const [session = ""] = sealed.split(".");
    const expected = Buffer.from(seal(session, authorization));
    const actual = Buffer.from(sealed);

    return actual.length === expected.length && timingSafeEqual(actual, expected) ? session : null;
  };

  return { seal, open };
}

const unauthorized = HttpServerRequest.HttpServerRequest.pipe(
  Effect.map((request) =>
    HttpServerResponse.text("Send a valid bearer token.", {
      status: 401,
      headers: { "www-authenticate": challenge(request) },
    }),
  ),
);

const unavailable = HttpServerResponse.text("The hub couldn't check the token. Try again.", {
  status: 503,
});

const unknownSession = HttpServerResponse.jsonUnsafe(
  {
    jsonrpc: "2.0",
    id: null,
    error: {
      code: McpSchema.INVALID_REQUEST_ERROR_CODE,
      message: "Unknown or expired session. Send initialize to start a new one.",
    },
  },
  { status: 404 },
);

const asksForUpdate = Schema.is(
  Schema.Struct({
    method: Schema.Literal("initialize"),
    params: Schema.Struct({ clientInfo: Schema.Struct({ name: Schema.Literal("fleetfrog") }) }),
  }),
);

const BearerOnly = HttpRouter.middleware(
  Effect.gen(function* () {
    const context = yield* Effect.context<SqlClient.SqlClient | ChangeNotices>();
    const { release } = yield* AgentUpdates;
    const { seal, open } = sealSessions();

    return (serve) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const { authorization, [sessionHeader]: sealed } = request.headers;

        if (authorization === undefined) {
          return yield* unauthorized;
        }

        const caller = yield* authenticateClient(authorization, mcpResource(request)).pipe(
          Effect.provideContext(context),
          rpcStorage,
        );

        const binding = caller.rotating ? JSON.stringify([caller.owner, caller.id]) : authorization;
        const session = sealed === undefined ? undefined : open(sealed, binding);

        if (session === null) {
          return unknownSession;
        }

        if (
          session === undefined &&
          request.method === "POST" &&
          !request.headers["mcp-protocol-version"] &&
          (yield* SubscriptionRef.get(release)) !== null &&
          (yield* request.json.pipe(Effect.option, Effect.map(Option.exists(asksForUpdate)))) &&
          (yield* checkedRelease(release)) instanceof Set
        ) {
          return HttpServerResponse.text(
            `FleetFrog ${hubVersion} isn't available yet. Try again after it's released.`,
            { status: 503 },
          );
        }

        const response =
          session === undefined
            ? yield* serve
            : yield* serve.pipe(
                Effect.provideService(
                  HttpServerRequest.HttpServerRequest,
                  request.modify({ headers: Headers.set(request.headers, sessionHeader, session) }),
                ),
              );

        yield* HttpEffect.appendPreResponseHandler((_, sent) => {
          const started = sent.headers[sessionHeader];

          return Effect.succeed(
            HttpServerResponse.setHeaders(sent, {
              "cache-control": "no-store",
              ...(started && { [sessionHeader]: seal(started, binding) }),
            }),
          );
        });

        return response;
      }).pipe(
        Effect.catchTags({
          Denied: () => unauthorized,
          StorageUnavailable: () => Effect.succeed(unavailable),
        }),
      );
  }),
).layer;

const Unserved = HttpRouter.add("*", `${mcpPath}/*`, HttpServerResponse.empty({ status: 404 }));

const McpRoutes = Layer.unwrap(
  Effect.gen(function* () {
    const client = yield* RpcTest.makeClient(ClientRpcs, {
      flatten: true,
      disableFatalDefects: true,
    });

    return McpServer.layerHttp({
      ...mcpServer,
      version: hubVersion,
      path: mcpPath,
      protocols: [
        McpProtocol.v2026_07_28,
        McpProtocol.v2025_11_25,
        McpProtocol.v2025_06_18,
        McpProtocol.v2025_03_26,
      ],
      allowSubscriptions: false,
      registrations: clientTools(
        HttpServerRequest.HttpServerRequest.pipe(
          Effect.map((request) => ({
            client,
            origin: Option.getOrElse(requestOrigin(request), () => ""),
          })),
        ),
      ),
    });
  }),
);

export const HubMcpServer = Layer.merge(McpRoutes, Unserved).pipe(
  Layer.provide([
    BearerOnly,
    ProjectHandlers,
    ActionHandlers,
    HistoryHandlers,
    LibraryHandlers,
    SkillHandlers,
    LibraryTreeHandlers,
    NameHandlers,
    McpAuthenticationLive,
  ]),
  Layer.orDie,
);
