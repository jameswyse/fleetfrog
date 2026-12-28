import { createHash, createHmac } from "node:crypto";

import { Clock, DateTime, Effect, Option, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { localPath } from "@fleetfrog/protocol/dashboard/auth";

import { sealedText } from "./sealedText.ts";

const maximumCompletionsPerAccount = 64;
const hashState = (state: string) => createHash("sha256").update(state).digest("hex");

const receipt = (state: string, sessionHash: string) =>
  sealedText(state, "fleetfrog/oidc/receipt/" + sessionHash);

const decodeReceipts = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ destination: Schema.NullOr(Schema.String) })),
);

export const oidcCallbacks = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`insert into settings(id) values(1) on conflict (id) do nothing`;

  const [{ key }] = yield* sql`select approval_revision_key as key from settings where id=1`.pipe(
    Effect.flatMap(
      Schema.decodeUnknownEffect(Schema.Tuple([Schema.Struct({ key: Schema.String })])),
    ),
  );

  return {
    ...sealedText(key, "fleetfrog/oidc/pending"),
    resume: Effect.fnUntraced(function* (state: string, sessionHash: string) {
      const [row] = yield* sql`select destination from oidc_callbacks
        where state_hash = ${hashState(state)} and expires_at > ${DateTime.formatIso(yield* DateTime.now)}`.pipe(
        Effect.flatMap(decodeReceipts),
      );

      if (!row?.destination) {
        return null;
      }

      return receipt(state, sessionHash)
        .open(row.destination)
        .pipe(Option.map(localPath), Option.getOrNull);
    }),
    claim: Effect.fnUntraced(function* (
      state: string,
      expiresAt: number,
      { issuer, subject }: { readonly issuer: string; readonly subject: string },
    ) {
      const now = yield* Clock.currentTimeMillis;

      if (now >= expiresAt) {
        return "Expired" as const;
      }

      yield* sql`delete from oidc_callbacks where expires_at <= ${DateTime.formatIso(DateTime.makeUnsafe(now))}`;

      const accountHash = createHmac("sha256", key)
        .update("fleetfrog/oidc/account/")
        .update(JSON.stringify([issuer, subject]))
        .digest("hex");

      const [full] = yield* sql`select 1 from oidc_callbacks where account_hash = ${accountHash}
        limit 1 offset ${maximumCompletionsPerAccount - 1}`;

      if (full) {
        return "Limited" as const;
      }

      const result = yield* sql`insert into oidc_callbacks(state_hash, account_hash, expires_at)
        values (${hashState(state)}, ${accountHash}, ${DateTime.formatIso(DateTime.makeUnsafe(expiresAt))})
        on conflict do nothing returning 1`;

      return result.length === 1 ? ("Claimed" as const) : ("Expired" as const);
    }),
    remember: (state: string, sessionHash: string, redirect: string) =>
      sql`update oidc_callbacks set destination = ${receipt(state, sessionHash).seal(redirect)}
        where state_hash = ${hashState(state)}`,
  };
});
