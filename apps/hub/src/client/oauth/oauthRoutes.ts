import { Effect, Layer, Option, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { mcpPath } from "@fleetfrog/protocol/dashboard/clientApi";
import { authorizePath } from "@fleetfrog/protocol/dashboard/clientSignIn";

import { requestOrigin } from "../../http/requestOrigin.ts";
import { httpStorage } from "../../persistence/storageFailure.ts";
import { mcpResource } from "../mcpResource.ts";
import { CodeExchange, endSignIn, redeemCode, refreshSignIn } from "./clientSignIns.ts";
import { RefreshExchange } from "./oauthTokens.ts";
import { ClientId, registeredName, Registration } from "./registeredClient.ts";

const resourceMetadataPath = "/.well-known/oauth-protected-resource";
const registerPath = "/oauth/register";
const tokenPath = "/oauth/token";
const revokePath = "/oauth/revoke";
const publicClient = ["none"];

function json(body: Schema.JsonObject, status = 200) {
  return HttpServerResponse.jsonUnsafe(body, {
    status,
    headers: { "cache-control": "no-store" },
  });
}

const failure = (error: string) => json({ error }, 400);

export function challenge(request: HttpServerRequest.HttpServerRequest) {
  const parameters = [
    ...(request.headers.authorization === undefined ? [] : [`error="invalid_token"`]),
    ...requestOrigin(request).pipe(
      Option.map((origin) => `resource_metadata="${origin}${resourceMetadataPath}${mcpPath}"`),
      Option.toArray,
    ),
  ];

  return `Bearer ${parameters.join(", ")}`.trim();
}

const describe = (path: HttpRouter.PathInput, metadata: (origin: string) => Schema.JsonObject) =>
  HttpRouter.add(
    "GET",
    path,
    HttpServerRequest.HttpServerRequest.pipe(
      Effect.map((request) =>
        Option.match(requestOrigin(request), {
          onNone: () => failure("invalid_request"),
          onSome: (origin) => json(metadata(origin)),
        }),
      ),
    ),
  );

const resourceMetadata = (origin: string) => ({
  resource: origin + mcpPath,
  resource_name: "FleetFrog",
  authorization_servers: [origin],
  bearer_methods_supported: ["header"],
});

const serverMetadata = (origin: string) => ({
  issuer: origin,
  authorization_endpoint: origin + authorizePath,
  client_id_metadata_document_supported: true,
  registration_endpoint: origin + registerPath,
  token_endpoint: origin + tokenPath,
  token_endpoint_auth_methods_supported: publicClient,
  revocation_endpoint: origin + revokePath,
  revocation_endpoint_auth_methods_supported: publicClient,
  response_types_supported: ["code"],
  grant_types_supported: ["authorization_code", "refresh_token"],
  code_challenge_methods_supported: ["S256"],
  authorization_response_iss_parameter_supported: true,
});

const body = <A, E extends { readonly _tag: "SchemaError" | "HttpServerError" }, R>(
  decode: Effect.Effect<A, E, R>,
) => decode.pipe(Effect.option);

const register = Effect.gen(function* () {
  const registration = yield* body(HttpServerRequest.schemaBodyJson(Registration));

  if (Option.isNone(registration)) {
    return failure("invalid_client_metadata");
  }

  const client = {
    client_name: registeredName(registration.value),
    redirect_uris: registration.value.redirect_uris,
  };

  const id = yield* Schema.encodeEffect(ClientId)(client).pipe(Effect.option);

  return Option.match(id, {
    onNone: () => failure("invalid_client_metadata"),
    onSome: (client_id) =>
      json(
        {
          ...client,
          client_id,
          token_endpoint_auth_method: "none",
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
        },
        201,
      ),
  });
});

const TokenRequest = Schema.Union([
  Schema.Struct({ ...CodeExchange.fields, grant_type: Schema.Literal("authorization_code") }),
  Schema.Struct({ ...RefreshExchange.fields, grant_type: Schema.Literal("refresh_token") }),
  Schema.Struct({ grant_type: Schema.String }),
]);

const token = Effect.gen(function* () {
  const request = yield* body(HttpServerRequest.schemaBodyUrlParams(TokenRequest));

  if (Option.isNone(request)) {
    return failure("invalid_request");
  }

  const input = request.value;

  if (!("code" in input) && !("refresh_token" in input)) {
    return failure(
      input.grant_type === "authorization_code" || input.grant_type === "refresh_token"
        ? "invalid_request"
        : "unsupported_grant_type",
    );
  }

  const result =
    "code" in input
      ? yield* redeemCode(input)
      : yield* refreshSignIn(input, mcpResource(yield* HttpServerRequest.HttpServerRequest));

  return "error" in result ? failure(result.error) : json({ ...result, token_type: "Bearer" });
}).pipe(httpStorage);

const revoke = Effect.gen(function* () {
  const request = yield* body(
    HttpServerRequest.schemaBodyUrlParams(Schema.Struct({ token: Schema.String })),
  );

  if (Option.isNone(request)) {
    return failure("invalid_request");
  }

  yield* endSignIn(request.value.token);

  return HttpServerResponse.empty({ status: 200, headers: { "cache-control": "no-store" } });
}).pipe(httpStorage);

export const OAuthRoutes = Layer.mergeAll(
  describe(resourceMetadataPath, resourceMetadata),
  describe(`${resourceMetadataPath}${mcpPath}`, resourceMetadata),
  describe("/.well-known/oauth-authorization-server", serverMetadata),
  HttpRouter.add("POST", registerPath, register),
  HttpRouter.add("POST", tokenPath, token),
  HttpRouter.add("POST", revokePath, revoke),
);
