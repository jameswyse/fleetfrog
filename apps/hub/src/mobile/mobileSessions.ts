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

const MobileScope = Schema.Literals(["mobile-read", "mobile-organize"]);
type MobileScope = typeof MobileScope.Type;

const consent = Schema.Struct({
  owner: UserId,
  challenge: nonce,
  state: nonce,
  scope: MobileScope,
  notifications: Schema.optionalKey(Schema.Literal("1")),
});

const exchange = Schema.Struct({
  code: nonce,
  verifier: nonce,
  device: Schema.optionalKey(ClientLabel),
});

const token = () => randomBytes(32).toString("base64url");

const codeKey = (scope: MobileScope, origin: string, code: string, challenge: string) =>
  `${scope}-code:` + hashSessionToken(JSON.stringify([origin, code, challenge]));

export const mobileSessionHash = (
  origin: string,
  secret: string,
  scope: MobileScope = "mobile-read",
) => `${scope}:` + hashSessionToken(JSON.stringify([origin, secret]));

const headers = { "cache-control": "no-store" };

export const signedInHeaders = (expiresAt: string) => ({
  ...headers,
  "fleetfrog-expires-at": expiresAt,
});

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

  const { owner, challenge, state, scope } = input.value;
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
        token_hash: codeKey(scope, origin, code, challenge),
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

const mobileExpiry = (now: DateTime.Utc) =>
  DateTime.formatIso(DateTime.endOf(DateTime.add(now, { days: 30 }), "day"));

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

  const codes = MobileScope.literals.map((scope) => codeKey(scope, origin, code, challenge));
  const hashes = MobileScope.literals.map((scope) => mobileSessionHash(origin, secret, scope));

  const rows = yield* sql`update dashboard_sessions s
    set device_id = gen_random_uuid(), device_label = ${label}, created_at = ${DateTime.formatIso(now)},
    token_hash = issued.hash, expires_at = ${mobileExpiry(now)}
    from unnest(${codes}::text[], ${hashes}::text[]) issued(code, hash)
    where s.token_hash = issued.code and s.expires_at > ${DateTime.formatIso(now)}
    returning s.user_id`;

  return rows.length === 1
    ? HttpServerResponse.jsonUnsafe({ token: secret }, { headers })
    : invalid;
}).pipe(httpStorage);

const MobileAccount = Schema.Struct({ owner: UserId, role: Role });
export type MobileAccount = typeof MobileAccount.Type;

export interface MobileSession extends MobileAccount {
  readonly hash: string;
  readonly canOrganize: boolean;
  readonly expiresAt: string;
}

const decodeSessions = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      ...MobileAccount.fields,
      hash: Schema.String,
      canOrganize: Schema.Boolean,
      expiresAt: Schema.DateTimeUtcFromString,
    }),
  ),
);

export const requestedMobileHashes = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const origin = Option.getOrNull(requestOrigin(request));
  const secret = /^Bearer ([A-Za-z0-9_-]{43})$/u.exec(request.headers.authorization ?? "")?.[1];

  return origin && secret
    ? MobileScope.literals.map((scope) => mobileSessionHash(origin, secret, scope))
    : [];
});

export const mobileUnauthorized = Effect.gen(function* () {
  const hashes = yield* requestedMobileHashes;

  if (hashes.length > 0) {
    const sql = yield* SqlClient.SqlClient;
    const now = DateTime.formatIso(yield* DateTime.now);

    const [ended] =
      yield* sql`select 1 from disconnected_devices where token_hash = any(${hashes}) and expires_at > ${now}`;

    if (ended) {
      return HttpServerResponse.empty({
        status: 401,
        headers: { ...headers, "fleetfrog-sign-in": "disconnected" },
      });
    }
  }

  return HttpServerResponse.empty({ status: 401, headers });
});

export const mobileAccount = Effect.gen(function* () {
  const hashes = yield* requestedMobileHashes;

  if (hashes.length === 0) {
    return null;
  }

  const sql = yield* SqlClient.SqlClient;

  const lookup = Effect.fnUntraced(function* (lock: boolean) {
    const [row] =
      yield* sql`select user_id as owner, role, token_hash as hash, expires_at as "expiresAt",
        starts_with(token_hash, 'mobile-organize:') as "canOrganize"
      from dashboard_sessions join users on users.id = dashboard_sessions.user_id
      where token_hash = any(${hashes})
      ${lock ? sql`for update of dashboard_sessions` : sql``}`.pipe(Effect.flatMap(decodeSessions));

    const now = yield* DateTime.now;

    if (!row || DateTime.isLessThanOrEqualTo(row.expiresAt, now)) {
      return null;
    }

    const account: MobileSession = { ...row, expiresAt: DateTime.formatIso(row.expiresAt) };
    const expiresAt = mobileExpiry(now);

    return { account, renewal: account.expiresAt < expiresAt ? expiresAt : null };
  });

  const session = yield* lookup(false);

  if (!session?.renewal) {
    return session?.account ?? null;
  }

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const locked = yield* lookup(true);

      if (!locked?.renewal) {
        return locked?.account ?? null;
      }

      yield* sql`update dashboard_sessions set expires_at = ${locked.renewal} where token_hash = ${locked.account.hash}`;

      return { ...locked.account, expiresAt: locked.renewal };
    }),
  );
});
