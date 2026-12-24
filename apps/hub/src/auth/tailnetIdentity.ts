import { Effect, Option, Schema } from "effect";
import { HttpServerRequest } from "effect/http";

import { Email } from "@fleetfrog/protocol/domain/user";

import { tailscaleIdentity } from "../http/serveSocket.ts";

export class TailscaleRejected extends Schema.TaggedError<
  TailscaleRejected,
  { readonly brand: unique symbol }
>()("TailscaleRejected", {
  reason: Schema.Literals(["Off", "NoIdentity", "InvalidEmail", "EmailTaken"]),
}) {}

const decodeEmail = Schema.decodeUnknownOption(Email);

export const tailnetIdentity = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const identity = tailscaleIdentity(request);

  if (Option.isNone(identity)) {
    return yield* new TailscaleRejected({ reason: "NoIdentity" });
  }

  const { login, name } = identity.value;
  const email = decodeEmail(login);

  if (Option.isNone(email)) {
    return yield* new TailscaleRejected({ reason: "InvalidEmail" });
  }

  return { login, name, email: email.value };
});
