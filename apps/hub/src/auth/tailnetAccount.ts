import { Effect, Option, Schema } from "effect";
import { HttpServerRequest } from "effect/http";

import { Email } from "@fleetfrog/protocol/domain/user";

import { tailscaleIdentity } from "../http/serveSocket.ts";
import { UserStore } from "./userStore.ts";

export class TailscaleRejected extends Schema.TaggedError<
  TailscaleRejected,
  { readonly brand: unique symbol }
>()("TailscaleRejected", {
  reason: Schema.Literals(["Off", "NoIdentity", "InvalidEmail", "EmailTaken"]),
}) {}

const decodeEmail = Schema.decodeUnknownOption(Email);

export const tailnetAccount = Effect.fnUntraced(function* (options: { readonly admin: boolean }) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const identity = tailscaleIdentity(request);

  if (Option.isNone(identity)) {
    return yield* new TailscaleRejected({ reason: "NoIdentity" });
  }

  const { name } = identity.value;
  const tailnetLogin = identity.value.login;
  const email = decodeEmail(tailnetLogin);

  if (Option.isNone(email)) {
    return yield* new TailscaleRejected({ reason: "InvalidEmail" });
  }

  return yield* UserStore.use((users) =>
    users.signInFromTailscale({
      login: tailnetLogin,
      email: email.value,
      name,
      admin: options.admin,
    }),
  ).pipe(
    Effect.catchTag("EmailTaken", () =>
      Effect.fail(new TailscaleRejected({ reason: "EmailTaken" })),
    ),
  );
});
