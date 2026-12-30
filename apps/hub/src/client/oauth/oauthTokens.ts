import { hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { ClientGrant } from "@fleetfrog/protocol/dashboard/clientGrants";
import { UserId } from "@fleetfrog/protocol/domain/user";

import { hashGrant } from "../clientGrants.ts";
import { renewCliMachine, tokenChallenge } from "./cliMachine.ts";

const lifetime = 15 * 60;
const accessPrefix = "ff.at.";
export const isRotatingAccess = (token: string) => token.startsWith(accessPrefix);

export const RefreshExchange = Schema.Struct({
  refresh_token: Schema.NonEmptyString,
  fleetfrog_machine_hint: Schema.optionalKey(Schema.String),
  client_id: Schema.optionalKey(Schema.String),
  resource: Schema.optionalKey(Schema.String),
});

const secret = () => randomBytes(32).toString("base64url");

const grant = Schema.Struct({ owner: UserId, id: ClientGrant.fields.id });
const decodeGrant = Schema.decodeUnknownEffect(Schema.Array(grant));

const decodeRotation = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      client_hash: Schema.String,
      resource: Schema.String,
      retry_salt: Schema.NullOr(Schema.String),
      current_hash: Schema.String,
      access_version: Schema.Int,
      remaining: Schema.Int,
      retry: Schema.Boolean,
    }),
  ),
);

const matches = (value: string, digest: string) =>
  timingSafeEqual(Buffer.from(hashGrant(value)), Buffer.from(digest));

const successors = (previous: string, salt: string, accessVersion = 0) => {
  const derive = (purpose: string) =>
    Buffer.from(hkdfSync("sha256", previous, salt, purpose, 32)).toString("base64url");

  return {
    access_token: accessPrefix + derive(`access-${accessVersion}`),
    refresh_token: derive("refresh"),
  };
};

const store = Effect.fnUntraced(function* (
  { owner, id }: typeof grant.Type,
  clientHash: string,
  tokens: ReturnType<typeof successors>,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`insert into oauth_tokens (owner, grant_id, client_hash, access_hash, refresh_hash)
    values (${owner}, ${id}, ${clientHash}, ${hashGrant(tokens.access_token)}, ${hashGrant(tokens.refresh_token)})`;

  return { ...tokens, expires_in: lifetime };
});

export const issueTokens = (owner: UserId, id: string, clientId: string) =>
  store({ owner, id }, hashGrant(clientId), {
    access_token: accessPrefix + secret(),
    refresh_token: secret(),
  });

export function accessCondition(sql: SqlClient.SqlClient, token: string) {
  const digest = hashGrant(token);

  return isRotatingAccess(token)
    ? sql`(project_grants.owner, project_grants.id) = (select owner, grant_id from oauth_tokens
          where access_hash=${digest} and issued_at + ${lifetime} * interval '1 second' > clock_timestamp())`
    : sql`token_hash=${digest}`;
}

export const rotateTokens = Effect.fnUntraced(function* (
  request: typeof RefreshExchange.Type,
  resource: string | null,
) {
  const sql = yield* SqlClient.SqlClient;
  const hash = hashGrant(request.refresh_token);
  const invalid = { error: "invalid_grant" } as const;

  const [client] = yield* sql`select owner, id from project_grants
    where (owner, id) = (select owner, grant_id from oauth_tokens where refresh_hash=${hash})
    for update`.pipe(Effect.flatMap(decodeGrant));

  if (!client) {
    return invalid;
  }

  const { owner, id } = client;

  const [row] =
    yield* sql`select t.client_hash, g.resource, t.retry_salt, c.refresh_hash as current_hash, c.access_version,
      ceil(extract(epoch from c.issued_at + ${lifetime} * interval '1 second' - clock_timestamp()))::int as remaining,
      coalesce(c.confirmed_at > clock_timestamp() - interval '60 seconds', true) as retry
    from oauth_tokens t join project_grants g on (g.owner,g.id)=(t.owner,t.grant_id)
    join oauth_tokens c on (c.owner,c.grant_id)=(g.owner,g.id) and c.rotated_at is null
    where t.refresh_hash=${hash} and coalesce(t.rotated_at, t.issued_at) > clock_timestamp() - interval '90 days'`.pipe(
      Effect.flatMap(decodeRotation),
    );

  if (!row || (request.client_id !== undefined && !matches(request.client_id, row.client_hash))) {
    return invalid;
  }

  if (
    resource !== row.resource ||
    (request.resource !== undefined && request.resource !== resource)
  ) {
    return { error: "invalid_target" } as const;
  }

  const updateMachine = request.fleetfrog_machine_hint
    ? renewCliMachine(
        owner,
        id,
        tokenChallenge(request.refresh_token),
        request.fleetfrog_machine_hint,
      )
    : Effect.void;

  if (row.retry_salt !== null) {
    const expired = row.remaining <= 0;
    const version = expired ? row.access_version + 1 : row.access_version;
    const pair = successors(request.refresh_token, row.retry_salt, version);

    if (!row.retry || !matches(pair.refresh_token, row.current_hash)) {
      return { reused: client } as const;
    }

    yield* updateMachine;

    if (expired) {
      yield* sql`update oauth_tokens set access_hash=${hashGrant(pair.access_token)},
        issued_at=clock_timestamp(), access_version=${version} where refresh_hash=${row.current_hash}`;
    }

    return { ...pair, expires_in: expired ? lifetime : row.remaining };
  }

  yield* updateMachine;

  const salt = secret();
  yield* sql`update oauth_tokens set rotated_at=clock_timestamp(), retry_salt=${salt} where refresh_hash=${hash}`;
  yield* sql`delete from oauth_tokens where owner=${owner} and grant_id=${id}
    and rotated_at < statement_timestamp() - interval '90 days'`;

  return yield* store(client, row.client_hash, successors(request.refresh_token, salt));
});
