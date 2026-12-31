import { createHash, randomBytes } from "node:crypto";

import { DateTime, Effect, Option, Schema } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";

import { ClientLabel } from "@fleetfrog/protocol/dashboard/clientGrants";
import { Role, UserId } from "@fleetfrog/protocol/domain/user";

import { shownClient } from "../approvals/untrustedText.ts";
import { DashboardSessions, hashSessionToken } from "../auth/dashboardSessions.ts";
import { requestOrigin } from "../http/requestOrigin.ts";
import { httpStorage } from "../persistence/storageFailure.ts";
import { PhonePush } from "./notifications/applePush.ts";

const nonce = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u));

const consent = Schema.Struct({
  owner: UserId,
  challenge: nonce,
  state: nonce,
  scope: Schema.Literal("mobile-read"),
  notifications: Schema.optionalKey(Schema.Literal("1")),
});

const exchange = Schema.Struct({
  code: nonce,
  verifier: nonce,
  device: Schema.optionalKey(ClientLabel),
});

const token = () => randomBytes(32).toString("base64url");

const codeKey = (origin: string, code: string, challenge: string) =>
  "mobile-read-code:" + hashSessionToken(JSON.stringify([origin, code, challenge]));

export const mobileSessionHash = (origin: string, secret: string) =>
  "mobile-read:" + hashSessionToken(JSON.stringify([origin, secret]));

const headers = { "cache-control": "no-store" };

const invalid = HttpServerResponse.text("Start sign-in again in the FleetFrog app.", {
  status: 400,
  headers,
});

export const connectMobile = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const origin = Option.getOrNull(requestOrigin(request));

  if (!origin || origin !== request.headers.origin) {
    return invalid;
  }

  const input = yield* HttpServerRequest.schemaBodyUrlParams(consent).pipe(Effect.option);

  if (Option.isNone(input)) {
    return invalid;
  }

  const { owner, challenge, state } = input.value;
  const sessions = yield* DashboardSessions;
  const sql = yield* SqlClient.SqlClient;

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const viewer = yield* sessions
        .viewer(request.headers, "write")
        .pipe(Effect.catchTag("NotSignedIn", () => Effect.succeed(null)));

      if (viewer?._tag !== "SignedIn" || viewer.userId !== owner) {
        return invalid;
      }

      const code = token();
      const now = yield* DateTime.now;
      yield* sql`insert into dashboard_sessions ${sql.insert({
        notification_consent: input.value.notifications === "1" && (yield* PhonePush).send !== null,
        token_hash: codeKey(origin, code, challenge),
        user_id: owner,
        created_at: DateTime.formatIso(now),
        expires_at: DateTime.formatIso(DateTime.add(now, { minutes: 1 })),
      })}`;
      const query = new URLSearchParams({ code, state, iss: origin });

      return HttpServerResponse.redirect(`dev.fleetfrog.app:/connected?${query.toString()}`, {
        status: 303,
        headers,
      });
    }),
  );
}).pipe(httpStorage);

export const exchangeMobileCode = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const origin = Option.getOrNull(requestOrigin(request));
  const input = yield* HttpServerRequest.schemaBodyJson(exchange).pipe(Effect.option);

  if (!origin || Option.isNone(input)) {
    return invalid;
  }

  const { code, verifier, device } = input.value;
  const label = shownClient(device ?? null) ?? "FleetFrog app";
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const secret = token();
  const now = yield* DateTime.now;
  const sql = yield* SqlClient.SqlClient;

  const rows = yield* sql`update dashboard_sessions
    set device_id = gen_random_uuid(), device_label = ${label}, created_at = ${DateTime.formatIso(now)},
    token_hash = ${mobileSessionHash(origin, secret)}, expires_at = ${DateTime.formatIso(DateTime.add(now, { days: 30 }))}
    where token_hash = ${codeKey(origin, code, challenge)} and expires_at > ${DateTime.formatIso(now)}
    returning user_id`;

  return rows.length === 1
    ? HttpServerResponse.jsonUnsafe({ token: secret }, { headers })
    : invalid;
}).pipe(httpStorage);

const MobileAccount = Schema.Struct({ owner: UserId, role: Role });
export type MobileAccount = typeof MobileAccount.Type;
const decodeAccount = Schema.decodeUnknownEffect(Schema.Array(MobileAccount));

export const mobileAccount = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const origin = Option.getOrNull(requestOrigin(request));
  const secret = /^Bearer ([A-Za-z0-9_-]{43})$/u.exec(request.headers.authorization ?? "")?.[1];

  if (!origin || !secret) {
    return null;
  }

  const sql = yield* SqlClient.SqlClient;
  const hash = mobileSessionHash(origin, secret);

  const [account] = yield* sql`select user_id as owner,role from dashboard_sessions
    join users on users.id = dashboard_sessions.user_id
    where token_hash = ${hash} and expires_at > ${DateTime.formatIso(yield* DateTime.now)}`.pipe(
    Effect.flatMap(decodeAccount),
  );

  return account ? { ...account, hash } : null;
});
