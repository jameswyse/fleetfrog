import { createPrivateKey, sign } from "node:crypto";
import { connect } from "node:http2";

import { NodeFileSystem } from "@effect/platform-node";
import {
  Config,
  Context,
  DateTime,
  Effect,
  FileSystem,
  Layer,
  Option,
  Redacted,
  Schema,
} from "effect";

import { HubConfig } from "../../hubConfig.ts";

import type { KeyObject } from "node:crypto";

export const Destination = Schema.Struct({
  environment: Schema.Literals(["sandbox", "production"]),
  token: Schema.String.check(Schema.isPattern(/^(?:[a-f0-9]{2}){1,256}$/u)),
  route: Schema.String.check(Schema.isUUID()),
});

export interface Notification {
  readonly topic: "approvals" | "resets";
  readonly title: string;
  readonly body: string;
}

interface Delivery {
  readonly collapseId: string;
  readonly expiration: number;
}

export type SendNotification = (
  device: typeof Destination.Type,
  notification: Notification,
  delivery: Delivery,
) => Effect.Effect<"accepted" | "gone" | "failed" | "unknown">;

const servers = {
  sandbox: "https://api.sandbox.push.apple.com",
  production: "https://api.push.apple.com",
};

const rejected = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      reason: Schema.Literals([
        "BadDeviceToken",
        "BadTopic",
        "DeviceTokenNotForTopic",
        "InvalidProviderToken",
        "ExpiredProviderToken",
        "TooManyRequests",
        "ServiceUnavailable",
      ]),
    }),
  ),
);

const encoded = (data: { alg: string; kid: string } | { iss: string; iat: number }) =>
  Buffer.from(JSON.stringify(data)).toString("base64url");

export const applePush = Effect.fnUntraced(function* (
  key: KeyObject,
  keyId: string,
  teamId: string,
  endpoints: typeof servers = servers,
) {
  const jwt = yield* Effect.cachedWithTTL(
    Effect.gen(function* () {
      const iat = Math.floor((yield* DateTime.now).epochMilliseconds / 1000);
      const input = encoded({ alg: "ES256", kid: keyId }) + "." + encoded({ iss: teamId, iat });
      const signature = sign("sha256", Buffer.from(input), { key, dsaEncoding: "ieee-p1363" });

      return Redacted.make(input + "." + signature.toString("base64url"));
    }),
    "45 minutes",
  );

  const send: SendNotification = Effect.fn("ApplePush.send")(function* (
    { token, environment, route }: typeof Destination.Type,
    { topic, title, body }: Notification,
    { collapseId, expiration }: Delivery,
  ) {
    const auth = yield* jwt;
    const group = route + "-" + topic;

    const payload = JSON.stringify({
      aps: { alert: { title, body }, "thread-id": group },
      route,
      topic,
    });

    const client = connect(endpoints[environment]);

    const failure = { status: 0, reason: "NotConnected" };

    const { status, reason } = yield* Effect.callback<typeof failure>((resume) => {
      const failed = () => resume(Effect.succeed(failure));
      client.once("connect", () => {
        failure.reason = "NoResponse";
      });
      client.on("error", failed);
      client.on("close", failed);

      const request = client.request({
        ":method": "POST",
        ":path": "/3/device/" + token,
        authorization: "bearer " + Redacted.value(auth),
        "apns-topic": "dev.fleetfrog.app",
        "apns-push-type": "alert",
        "apns-expiration": String(expiration),
        "apns-collapse-id": collapseId,
      });

      request.on("error", failed);
      request.on("response", (headers) => {
        const code = headers[":status"] ?? 0;
        let response = "";
        request.setEncoding("utf8");
        request.on("data", (chunk: string) => {
          response += chunk;
        });
        request.on("end", () => {
          const error = rejected(response);

          resume(
            Effect.succeed({
              status: code,
              reason: Option.isSome(error) ? error.value.reason : "Other",
            }),
          );
        });
      });
      request.end(payload);
    }).pipe(
      Effect.ensuring(Effect.sync(() => client.destroy())),
      Effect.timeoutOrElse({ duration: "10 seconds", orElse: () => Effect.succeed(failure) }),
    );

    if (status === 410 || (status === 400 && reason === "BadDeviceToken")) {
      return "gone" as const;
    }

    if (status === 200) {
      return "accepted" as const;
    }

    yield* Effect.logWarning("Apple couldn't accept a notification.").pipe(
      Effect.annotateLogs({ status, reason }),
    );

    return status === 0 && reason === "NoResponse" ? ("unknown" as const) : ("failed" as const);
  });

  return send;
});

export class PhonePush extends Context.Service<
  PhonePush,
  { readonly send: SendNotification | null }
>()("fleetfrog/PhonePush") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const disabled = { send: null };

      if ((yield* HubConfig).demo) {
        return disabled;
      }

      const path = yield* Config.Redacted("FLEETFROG_APNS_KEY_FILE").pipe(Config.withDefault(null));

      if (!path) {
        return disabled;
      }

      const id = yield* Config.Redacted("FLEETFROG_APNS_KEY_ID").pipe(Config.withDefault(null));
      const team = yield* Config.Redacted("FLEETFROG_APNS_TEAM_ID").pipe(Config.withDefault(null));
      const fs = yield* FileSystem.FileSystem;

      const key = yield* fs.readFileString(Redacted.value(path)).pipe(
        Effect.flatMap((pem) =>
          Effect.try({ try: () => createPrivateKey(pem), catch: () => "invalid key" as const }),
        ),
        Effect.option,
      );

      if (
        !id ||
        !team ||
        !Redacted.value(id).trim() ||
        !Redacted.value(team).trim() ||
        Option.isNone(key) ||
        key.value.asymmetricKeyDetails?.namedCurve !== "prime256v1"
      ) {
        yield* Effect.logWarning(
          "Check the APNs key file, key ID and team ID to enable notifications.",
        );

        return disabled;
      }

      return { send: yield* applePush(key.value, Redacted.value(id), Redacted.value(team)) };
    }),
  ).pipe(Layer.provide(NodeFileSystem.layer));
}
