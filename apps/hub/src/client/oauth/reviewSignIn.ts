import { Option, Schema } from "effect";

import { mcpPath } from "@fleetfrog/protocol/dashboard/clientApi";
import { SignInDestination } from "@fleetfrog/protocol/dashboard/clientSignIn";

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

export function checkSignIn(input: ClientSignIn) {
  return decodeRequest(input).pipe(
    Option.flatMap((request) =>
      decodeClient(request.client_id).pipe(
        Option.filter((client) => acceptsRedirect(client, request.redirect_uri)),
        Option.map(({ client_name }) => ({ ...request, name: client_name })),
      ),
    ),
  );
}

export type CheckedSignIn = Option.Option.Value<ReturnType<typeof checkSignIn>>;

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

export function reviewSignIn(input: ClientSignIn, origin: string): ClientSignInReview {
  const request = Option.getOrNull(checkSignIn(input));

  if (request === null) {
    return { _tag: "Invalid" };
  }

  if (request.resource !== origin + mcpPath) {
    return { _tag: "OtherAddress", address: origin + mcpPath };
  }

  const url = new URL(request.redirect_uri);

  return {
    _tag: "Ready",
    name: request.name,
    destination: isLoopback(url)
      ? SignInDestination.cases.ThisDevice.make({ host: url.host })
      : SignInDestination.cases.Site.make({ host: url.host }),
    refusal: answer(request, origin, { error: "access_denied" }),
  };
}
