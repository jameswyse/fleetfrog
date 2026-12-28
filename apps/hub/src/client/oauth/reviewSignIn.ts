import { Effect, Option, Schema } from "effect";

import { mcpPath } from "@fleetfrog/protocol/dashboard/clientApi";
import { SignInDestination } from "@fleetfrog/protocol/dashboard/clientSignIn";

import { readMetadata } from "./clientMetadata.ts";
import { acceptsRedirect, ClientId, isLoopback, RedirectUri } from "./registeredClient.ts";

import type { ClientSignIn, ClientSignInReview } from "@fleetfrog/protocol/dashboard/clientSignIn";

const decodeRequest = Schema.decodeUnknownOption(
  Schema.Struct({
    response_type: Schema.Literal("code"),
    client_id: Schema.String,
    redirect_uri: RedirectUri,
    code_challenge: Schema.String.check(Schema.isPattern(/^[\w-]{43}$/)),
    code_challenge_method: Schema.Literal("S256"),
    state: Schema.optionalKey(Schema.String),
    resource: Schema.String,
  }),
);

const decodeClient = Schema.decodeOption(ClientId);

export const checkSignIn = Effect.fnUntraced(function* (
  input: ClientSignIn,
  approval?: { readonly reviewedName: string | undefined },
) {
  const request = Option.getOrNull(decodeRequest(input));

  if (!request) {
    return null;
  }

  const registered = Option.getOrNull(decodeClient(request.client_id));
  const client = registered ?? Option.getOrNull(yield* readMetadata(request.client_id));

  if (!registered && approval && approval.reviewedName !== client?.client_name) {
    return null;
  }

  return client && acceptsRedirect(client, request.redirect_uri)
    ? { ...request, name: client.client_name }
    : null;
});

type CheckedSignIn = NonNullable<Effect.Success<ReturnType<typeof checkSignIn>>>;

export function answer(
  { redirect_uri, state }: CheckedSignIn,
  origin: string,
  result: { readonly code: string } | { readonly error: "access_denied" },
) {
  const url = new URL(redirect_uri);

  for (const [name, value] of Object.entries({ ...result, state, iss: origin })) {
    if (value !== undefined) {
      url.searchParams.set(name, value);
    }
  }

  return url.href;
}

export const reviewSignIn = Effect.fnUntraced(function* (input: ClientSignIn, origin: string) {
  const request = yield* checkSignIn(input);

  if (request === null) {
    return { _tag: "Invalid" } as const;
  }

  if (request.resource !== origin + mcpPath) {
    return { _tag: "OtherAddress", address: origin + mcpPath } as const;
  }

  const url = new URL(request.redirect_uri);

  return {
    _tag: "Ready",
    name: request.name,
    destination: isLoopback(url)
      ? SignInDestination.cases.ThisDevice.make({ host: url.host })
      : SignInDestination.cases.Site.make({ host: url.host }),
    refusal: answer(request, origin, { error: "access_denied" }),
  } satisfies ClientSignInReview;
});
