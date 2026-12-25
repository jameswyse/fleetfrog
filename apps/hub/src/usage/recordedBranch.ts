import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { shellTools } from "../history/activity/shellPrograms.ts";
import { isoTime, recordedAt } from "../history/sessionHeader.ts";

import type { SessionId } from "@fleetfrog/protocol/domain/history";
import type { UserId } from "@fleetfrog/protocol/domain/user";

const decodeBranches = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ from: Schema.String, branch: Schema.NullOr(Schema.String) })),
);

const gitOptions = String.raw`git(?:\s+-(?:[Cc]\s+)?\S+)*\s+`;

const movesToAnotherBranch = [
  gitOptions +
    String.raw`(?:switch|checkout(?!\s+--\s)|worktree\s+(?:add|move)|branch\s+(?:-[mM]|--move))\M`,
  String.raw`gh\s+pr\s+checkout\M`,
].join("|");

const detachedHead = "HEAD";

export const readBranches = Effect.fnUntraced(function* (
  owner: UserId,
  session: typeof SessionId.Type,
) {
  const sql = yield* SqlClient.SqlClient;

  const changes = yield* sql`with recorded as (
      select a.at,nullif(a.details->>'branch',${detachedHead}) as branch from history_activity a
      where a.owner=${owner} and a.session=${session} and a.source='log' and a.kind='settings'
    ), left_unrecorded as (
      select min(${recordedAt(sql, "e")}) as at from history_events e
      join history_sessions s using(owner,session)
      where e.owner=${owner} and e.session=${session} and coalesce(s.source_tool,'codex')='codex'
        and e.kind='call' and e.ordinal<s.events
        and e.details::json->>'name'=any(${shellTools}::text[]) and e.body ~ ${movesToAnotherBranch}
        and exists(select 1 from recorded where branch is not null)
    )
    select ${isoTime(sql, sql`r.at`)} as "from",
      case when r.at>=l.at then null else r.branch end as branch
    from recorded r cross join left_unrecorded l
    union all
    select ${isoTime(sql, sql`l.at`)},null from left_unrecorded l where l.at is not null
    order by 1`.pipe(Effect.flatMap(decodeBranches));

  return (at: string) => (changes.findLast(({ from }) => from <= at) ?? changes[0])?.branch ?? null;
});
