import { Cache, DateTime, Duration, Effect, Exit, Option, Schema } from "effect";
import { HttpClientRequest, HttpClientResponse } from "effect/http";

import { TailscaleNodeId, type TailscaleDevice } from "@fleetfrog/protocol/domain/tailscale";

import { askService, callService, giveUpAfter20Seconds } from "../connections/callService.ts";
import {
  rateLimitedBy,
  tokenRejected,
  unavailable,
  type ConnectionFailure,
} from "../connections/connectionFailure.ts";

const api = "https://api.tailscale.com/api/v2";
const readDevicesScope = "devices:core:read";
const renewedBefore = Duration.minutes(5);

const secretRejected = tokenRejected(
  "Tailscale doesn't accept this client secret. It may be incomplete or revoked, so create a new OAuth client.",
);

const cannotReadDevices = tokenRejected(
  "This OAuth client can't read devices. Create one with Read turned on for Core, under Devices.",
);

const AccessToken = Schema.Struct({ access_token: Schema.String, expires_in: Schema.Finite });

const ListedDevice = Schema.Struct({
  nodeId: TailscaleNodeId,
  name: Schema.String,
  addresses: Schema.optionalKey(Schema.Array(Schema.String)),
  os: Schema.optionalKey(Schema.String),
  authorized: Schema.optionalKey(Schema.Boolean),
  isExternal: Schema.optionalKey(Schema.Boolean),
  isEphemeral: Schema.optionalKey(Schema.Boolean),
  clientVersion: Schema.optionalKey(Schema.String),
  updateAvailable: Schema.optionalKey(Schema.Boolean),
  connectedToControl: Schema.optionalKey(Schema.Boolean),
  lastSeen: Schema.optionalKey(Schema.String),
  keyExpiryDisabled: Schema.optionalKey(Schema.Boolean),
  expires: Schema.optionalKey(Schema.String),
});

type ListedDevice = typeof ListedDevice.Type;

const Devices = Schema.Struct({ devices: Schema.Array(ListedDevice) });

const recordedTime = (text = "") =>
  DateTime.make(text).pipe(
    Option.filter((time) => time.epochMilliseconds > 0),
    Option.getOrNull,
  );

export interface ReadDevice extends TailscaleDevice {
  readonly canBeAdded: boolean;
}

const systemsWithAgents = ["linux", "macOS"];

function describe(device: ListedDevice): ReadDevice {
  const { nodeId, name, addresses = [], os = "", clientVersion = "" } = device;

  return {
    nodeId,
    name,
    addresses,
    os,
    version: clientVersion.replace(/^v/, "").split("-")[0] || null,
    updateAvailable: device.updateAvailable ?? false,
    connection:
      device.authorized !== false && device.connectedToControl
        ? { _tag: "Online" }
        : { _tag: "Offline", lastSeenAt: recordedTime(device.lastSeen) },
    keyExpiresAt: device.keyExpiryDisabled ? null : recordedTime(device.expires),
    canBeAdded: systemsWithAgents.includes(os) && !device.isExternal && !device.isEphemeral,
  };
}

function refusal({ status, headers }: HttpClientResponse.HttpClientResponse) {
  switch (status) {
    case 401:
      return secretRejected;
    case 400:
    case 403:
      return cannotReadDevices;
    case 429:
      return rateLimitedBy("Tailscale", headers);
    default:
      return unavailable(`Tailscale couldn't answer (status ${status}).`);
  }
}

const answerTo = Effect.fnUntraced(function* <Answer extends Schema.Constraint>(
  answer: Answer,
  response: HttpClientResponse.HttpClientResponse,
) {
  if (response.status !== 200) {
    return yield* refusal(response);
  }

  return yield* HttpClientResponse.schemaBodyJson(answer)(response).pipe(
    Effect.mapError(() => unavailable("Tailscale's answer wasn't one the hub understands.")),
  );
});

const createAccessToken = Effect.fn("TailscaleApi.createAccessToken")(function* (secret: string) {
  const response = yield* askService(
    "Tailscale",
    HttpClientRequest.post(`${api}/oauth/token`).pipe(
      HttpClientRequest.bodyUrlParams({
        client_id: secret.split("-")[2] ?? "",
        client_secret: secret,
        grant_type: "client_credentials",
        scope: readDevicesScope,
      }),
    ),
  );

  return yield* answerTo(AccessToken, response);
});

const listDevices = Effect.fn("TailscaleApi.listDevices")(function* (token: string) {
  const response = yield* callService(
    "Tailscale",
    token,
    HttpClientRequest.get(`${api}/tailnet/-/devices`),
  );

  const { devices } = yield* answerTo(Devices, response);

  return devices.map(describe);
});

export const checkClientSecret = Effect.fn("TailscaleApi.checkClientSecret")(function* (
  secret: string,
) {
  const { access_token: token } = yield* createAccessToken(secret);

  yield* listDevices(token);
}, giveUpAfter20Seconds("Tailscale"));

export const deviceReader = Effect.gen(function* () {
  const tokens = yield* Cache.makeWith(createAccessToken, {
    capacity: 1,
    timeToLive: Exit.match({
      onSuccess: ({ expires_in }) => Duration.subtract(Duration.seconds(expires_in), renewedBefore),
      onFailure: () => Duration.zero,
    }),
  });

  const readWithSavedToken = (secret: string) =>
    Cache.get(tokens, secret).pipe(Effect.flatMap(({ access_token: token }) => listDevices(token)));

  return Effect.fn("Tailscale.readDevices")(
    (secret: string): Effect.Effect<ReadonlyArray<ReadDevice>, ConnectionFailure> =>
      readWithSavedToken(secret).pipe(
        Effect.catchIf(
          ({ reason }) => reason === "TokenRejected",
          () => Cache.invalidate(tokens, secret).pipe(Effect.andThen(readWithSavedToken(secret))),
        ),
      ),
    giveUpAfter20Seconds("Tailscale"),
  );
});
