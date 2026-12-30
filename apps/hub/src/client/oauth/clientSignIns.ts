import { createHash, randomBytes, randomUUID } from "node:crypto";

import { Effect, Redacted, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { mcpPath } from "@fleetfrog/protocol/dashboard/clientApi";
import { ClientGrant, ClientLabel } from "@fleetfrog/protocol/dashboard/clientGrants";
import { Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { UserId } from "@fleetfrog/protocol/domain/user";

import { AuditLog, decodeLabels, nameOf } from "../../activity/auditLog.ts";
import { ChangeNotices } from "../../dashboard/changeNotices.ts";
import { hashGrant } from "../clientGrants.ts";
import { accessCondition, issueTokens, type RefreshExchange, rotateTokens } from "./oauthTokens.ts";
import { answer, checkSignIn } from "./reviewSignIn.ts";

import type { ClientSignInApproval } from "@fleetfrog/protocol/dashboard/clientSignIn";

import type { Owner } from "../clientAuthenticationLive.ts";

const newSecret = () => randomBytes(32).toString("base64url");

export const approveSignIn = Effect.fnUntraced(function* (
  { owner, write }: Owner,
  {
    request,
    reviewedName,
    access,
    historyRead,
    settingsWrite = false,
    fleetActions = false,
  }: ClientSignInApproval,
  origin: string,
) {
  const checked = yield* checkSignIn(request, { reviewedName });

  if (checked === null || checked.resource !== origin + mcpPath) {
    return yield* new Denied();
  }

  const sql = yield* SqlClient.SqlClient;
  const code = newSecret();

  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* write;

      yield* sql`delete from client_sign_ins where expires_at <= now()`;
      yield* sql`insert into client_sign_ins (code_hash,owner,grant_id,client_id,redirect_uri,resource,
          code_challenge,label,access,history_read,settings_write,fleet_actions,expires_at)
        values (${hashGrant(code)},${owner},${randomUUID()},${checked.client_id},${checked.redirect_uri},
          ${checked.resource},${checked.code_challenge},${checked.name},${access},${historyRead},${settingsWrite},${fleetActions},
          now() + interval '5 minutes')`;
    }),
  );

  return { redirect: Redacted.make(answer(checked, origin, { code })) };
});

const clientsChanged = Effect.fnUntraced(function* (owner: UserId) {
  const sql = yield* SqlClient.SqlClient;
  const notices = yield* ChangeNotices;

  yield* sql.afterCommit(notices.publish(owner, ["clients"]));
});

const decodeSignIns = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      owner: UserId,
      grant_id: ClientGrant.fields.id,
      client_id: Schema.String,
      redirect_uri: Schema.String,
      resource: Schema.String,
      code_challenge: Schema.String,
      label: ClientLabel,
      access: ClientGrant.fields.access,
      history_read: Schema.Boolean,
      settings_write: Schema.Boolean,
      fleet_actions: Schema.Boolean,
      redeemed: Schema.Boolean,
    }),
  ),
);

export const CodeExchange = Schema.Struct({
  code: Schema.String,
  fleetfrog_machine_hint: Schema.optionalKey(Schema.String),
  client_id: Schema.String,
  code_verifier: Schema.String.check(Schema.isPattern(/^[\w.~-]{43,128}$/)),
  redirect_uri: Schema.optionalKey(Schema.String),
  resource: Schema.optionalKey(Schema.String),
});

const revokeReused = Effect.fnUntraced(function* (
  owner: UserId,
  id: string,
  reason: "CodeReused" | "RefreshTokenReused",
) {
  const sql = yield* SqlClient.SqlClient;
  const audit = yield* AuditLog;

  const [removed] =
    yield* sql`delete from project_grants where owner=${owner} and id=${id} returning label`.pipe(
      Effect.flatMap(decodeLabels),
    );

  if (removed) {
    yield* audit.recordForOwner({
      owner,
      by: null,
      event: { _tag: "ClientRevoked", reason },
      detail: nameOf(removed.label),
    });
    yield* clientsChanged(owner);
  }
});

export const redeemCode = Effect.fnUntraced(function* (exchange: typeof CodeExchange.Type) {
  const sql = yield* SqlClient.SqlClient;
  const audit = yield* AuditLog;
  const codeHash = hashGrant(exchange.code);
  const challenge = createHash("sha256").update(exchange.code_verifier).digest("base64url");

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const [signIn] = yield* sql`select owner,grant_id,client_id,redirect_uri,resource,
          code_challenge,label,access,history_read,settings_write,fleet_actions,redeemed
        from client_sign_ins where code_hash=${codeHash} and expires_at > now() for update`.pipe(
        Effect.flatMap(decodeSignIns),
      );

      if (
        !signIn ||
        signIn.client_id !== exchange.client_id ||
        signIn.code_challenge !== challenge ||
        signIn.redirect_uri !== (exchange.redirect_uri ?? signIn.redirect_uri)
      ) {
        return { error: "invalid_grant" } as const;
      }

      const { owner, grant_id: id, resource } = signIn;

      if (signIn.redeemed) {
        yield* revokeReused(owner, id, "CodeReused");

        return { error: "invalid_grant" } as const;
      }

      if (exchange.resource !== undefined && exchange.resource !== resource) {
        return { error: "invalid_target" } as const;
      }

      yield* sql`update client_sign_ins set redeemed=true where code_hash=${codeHash}`;
      yield* sql`insert into project_grants (id,owner,access,label,history_read,settings_write,fleet_actions,
          resource,signed_in_through,signed_in_at,cli_machine)
        values (${id},${owner},${signIn.access},${signIn.label},
          ${signIn.history_read},${signIn.settings_write},${signIn.fleet_actions},${resource},${new URL(signIn.redirect_uri).host},now(),
          (select id from machines where encode(sha256(convert_to(${challenge}||id,'UTF8')),'base64')=${exchange.fleetfrog_machine_hint ?? null}))`;
      yield* audit.recordForOwner({
        owner,
        by: { grant: null },
        event: { _tag: "ClientConnected", through: "SignIn" },
        detail: {
          ...nameOf(signIn.label),
          ...(signIn.settings_write && { settingsAccess: true }),
          ...(signIn.fleet_actions && { fleetAccess: true }),
        },
      });
      yield* clientsChanged(owner);

      return yield* issueTokens(owner, id, signIn.client_id);
    }),
  );
});

export const refreshSignIn = Effect.fnUntraced(function* (
  request: typeof RefreshExchange.Type,
  resource: string | null,
) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const result = yield* rotateTokens(request, resource);

      if ("reused" in result) {
        yield* revokeReused(result.reused.owner, result.reused.id, "RefreshTokenReused");

        return { error: "invalid_grant" } as const;
      }

      return result;
    }),
  );
});

const decodeEnding = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({ owner: UserId, id: ClientGrant.fields.id, label: ClientGrant.fields.label }),
  ),
);

export const endSignIn = Effect.fnUntraced(function* (token: string) {
  const sql = yield* SqlClient.SqlClient;
  const audit = yield* AuditLog;

  yield* sql.withTransaction(
    Effect.gen(function* () {
      const [ending] = yield* sql`select owner,id,label from project_grants
        where resource is not null and (${accessCondition(sql, token)} or (owner,id) = (
          select owner,grant_id from oauth_tokens where refresh_hash=${hashGrant(token)}
        )) for update`.pipe(Effect.flatMap(decodeEnding));

      if (!ending) {
        return;
      }

      const { owner, id, label } = ending;

      yield* audit.recordForOwner({
        owner,
        by: { grant: id },
        event: { _tag: "ClientRevoked", reason: "SignedOut" },
        detail: nameOf(label),
      });
      yield* sql`delete from project_grants where owner=${owner} and id=${id}`;
      yield* clientsChanged(owner);
    }),
  );
});
