import { Schema, SchemaGetter } from "effect";

import { ClientLabel } from "@fleetfrog/protocol/dashboard/clientGrants";

const hiddenCharacters = /[\p{C}\p{DI}\p{Zl}\p{Zp}]/gu;

export const cleanClientName = (name: string) =>
  name.slice(0, 100).replace(hiddenCharacters, "").trim();

const maximumClientIdLength = 4096;

export function isLoopback({ protocol, hostname }: URL) {
  return protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(hostname);
}

function isRedirectUri(uri: string) {
  if (!URL.canParse(uri) || uri.includes("#")) {
    return false;
  }

  const url = new URL(uri);

  return (
    url.username === "" && url.password === "" && (url.protocol === "https:" || isLoopback(url))
  );
}

export const RedirectUri = Schema.String.check(
  Schema.isMaxLength(2048),
  Schema.makeFilter(isRedirectUri),
);

const redirectUris = Schema.NonEmptyArray(RedirectUri).check(Schema.isMaxLength(20));

export const RegisteredClient = Schema.Struct({
  client_name: ClientLabel.check(
    Schema.makeFilter((name) => name.replace(hiddenCharacters, "") === name),
  ),
  redirect_uris: redirectUris,
});
type RegisteredClient = typeof RegisteredClient.Type;

export const Registration = Schema.Struct({
  client_name: Schema.optionalKey(Schema.String),
  redirect_uris: redirectUris,
});

export function registeredName({ client_name, redirect_uris }: typeof Registration.Type) {
  const shown = cleanClientName(client_name ?? "");

  return shown === "" ? new URL(redirect_uris[0]).host.slice(0, 100) : shown;
}

export const ClientId = Schema.String.check(Schema.isMaxLength(maximumClientIdLength)).pipe(
  Schema.decodeTo(Schema.String, {
    decode: SchemaGetter.decodeBase64UrlString(),
    encode: SchemaGetter.encodeBase64Url(),
  }),
  Schema.decodeTo(Schema.fromJsonString(RegisteredClient)),
);

function withoutLoopbackPort(uri: string) {
  const url = new URL(uri);

  if (!isLoopback(url)) {
    return uri;
  }

  url.port = "";

  return url.href;
}

export function acceptsRedirect({ redirect_uris }: RegisteredClient, requested: string) {
  return redirect_uris.some((uri) => withoutLoopbackPort(uri) === withoutLoopbackPort(requested));
}
