import { DateTime, Effect, type Schema } from "effect";
import { HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";

import { Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";

import { recordInstallation } from "../client/clientAuthenticationLive.ts";
import { transaction } from "../persistence/transaction.ts";
import { answerMobile } from "./mobileRead.ts";
import { mobileAccount, mobileUnauthorized, type MobileSession } from "./mobileSessions.ts";

import type { CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";

import type { HubConfig } from "../hubConfig.ts";

export const refuseMobile = (
  status: 403 | 404 | 409,
  refusal: Schema.JsonObject & { readonly reason: string },
) => HttpServerResponse.jsonUnsafe(refusal, { status, headers: { "cache-control": "no-store" } });

const requireSession = Effect.fnUntraced(function* ({ owner, hash }: MobileSession) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`lock table settings in share mode`;
  const now = DateTime.formatIso(yield* DateTime.now);

  const [session] = yield* sql`select 1 from users
    join dashboard_sessions on users.id = dashboard_sessions.user_id
    where token_hash = ${hash} and user_id = ${owner} and expires_at > ${now}
    for key share of users, dashboard_sessions`;

  if (!session) {
    return yield* new Denied();
  }

  return yield* recordInstallation;
}, transaction);

const writeAs = (session: MobileSession) =>
  Effect.context<SqlClient.SqlClient | HubConfig>().pipe(
    Effect.map((context) => requireSession(session).pipe(Effect.provideContext(context))),
  );

const whyDenied = Effect.flatMap(mobileAccount, (account) =>
  account ? Effect.succeed(refuseMobile(403, { reason: "NotAllowed" })) : mobileUnauthorized,
);

export const writeMobile = <E, R>(
  edit: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R | CurrentCaller>,
) =>
  answerMobile(
    ({ canOrganize }) =>
      canOrganize
        ? edit.pipe(
            Effect.catchIf(
              (error) => error instanceof Denied,
              () => whyDenied,
            ),
          )
        : Effect.succeed(refuseMobile(403, { reason: "SignInAgain" })),
    writeAs,
  );
