import { createHash } from "node:crypto";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { ChangeNotices } from "../../dashboard/changeNotices.ts";

import type { UserId } from "@fleetfrog/protocol/domain/user";

export const tokenChallenge = (secret: string) =>
  createHash("sha256").update(secret).digest("base64url");

export const matchingMachine = (sql: SqlClient.SqlClient, challenge: string, hint?: string) =>
  sql`select id from machines where encode(sha256(convert_to(${challenge}||id,'UTF8')),'base64')=${hint ?? null}`;

const decodeChange = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ first: Schema.Boolean })),
);

export const renewCliMachine = Effect.fnUntraced(function* (
  owner: UserId,
  id: string,
  challenge: string,
  hint: string,
) {
  const sql = yield* SqlClient.SqlClient;

  const [changed] = yield* sql`update project_grants g set cli_machine=m.id
    from (${matchingMachine(sql, challenge, hint)}) m
    where g.owner=${owner} and g.id=${id} and g.cli_machine is distinct from m.id
    returning old.cli_machine is null as first`.pipe(Effect.flatMap(decodeChange));

  if (!changed?.first) {
    return;
  }

  const grant = sql`g.owner=${owner} and g.id=${id}`;

  const origin = sql`coalesce(reported_origin,'{"app":"FleetFrog CLI"}'::jsonb)
    || jsonb_build_object('machine',g.cli_machine)`;

  yield* sql`update library_versions v set reported_origin=${origin}
    from project_grants g,library_items i where ${grant} and i.owner=g.owner and v.item_id=i.id
      and v.saved_by=g.id and v.started_at>=g.signed_in_at and v.reported_origin->>'machine' is null`;
  yield* sql`update library_archives a set reported_origin=${origin}
    from project_grants g,library_items i where ${grant} and i.owner=g.owner and a.item_id=i.id
      and a.archived_by=g.id and a.archived_at>=g.signed_in_at and a.reported_origin->>'machine' is null`;
  yield* sql`update project_records r set reported_origin=${origin}
    from project_grants g where ${grant} and r.owner=g.owner and r.recorded_by::text=g.id
      and r.recorded_at>=g.signed_in_at and r.reported_origin->>'machine' is null`;
  yield* sql.afterCommit(ChangeNotices.use((notices) => notices.publish(owner, ["saves"])));
});
