import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { mayMoveBranch, shellTools } from "../history/activity/shellPrograms.ts";
import { isoTime, recordedAt } from "../history/sessionHeader.ts";

import type { SessionId } from "@fleetfrog/protocol/domain/history";
import type { UserId } from "@fleetfrog/protocol/domain/user";

const decodeBranches = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ from: Schema.String, branch: Schema.NullOr(Schema.String) })),
);

const decodeCalls = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({ at: Schema.NullOr(Schema.String), tool: Schema.String, body: Schema.String }),
  ),
);

const mentionsBranchCommand = String.raw`\m(?:switch|checkout|co|merge|worktree|branch)\M`;
const detachedHead = "HEAD";

const leftRecordedBranch = Effect.fnUntraced(function* (
  owner: UserId,
  session: typeof SessionId.Type,
) {
  const sql = yield* SqlClient.SqlClient;

  const calls = yield* sql`select ${isoTime(sql, recordedAt(sql, "e"))} as at,
      e.details::json->>'name' as tool,e.body
    from history_events e join history_sessions s using(owner,session)
    where e.owner=${owner} and e.session=${session} and coalesce(s.source_tool,'codex')='codex'
      and e.kind='call' and e.ordinal<s.events
      and e.details::json->>'name'=any(${shellTools}::text[]) and e.body ~ ${mentionsBranchCommand}
    order by 1,e.ordinal`.pipe(Effect.flatMap(decodeCalls));

  return calls.find(({ tool, body }) => mayMoveBranch(tool, body))?.at ?? null;
});

export const readBranches = Effect.fnUntraced(function* (
  owner: UserId,
  session: typeof SessionId.Type,
) {
  const sql = yield* SqlClient.SqlClient;

  const recorded = yield* sql`select ${isoTime(sql, sql`a.at`)} as "from",
      nullif(a.details->>'branch',${detachedHead}) as branch
    from history_activity a
    where a.owner=${owner} and a.session=${session} and a.source='log' and a.kind='settings'
      and a.reader>0
    order by a.at`.pipe(Effect.flatMap(decodeBranches));

  if (recorded.every(({ branch }) => branch === null)) {
    return () => null;
  }

  const left = yield* leftRecordedBranch(owner, session);

  return (at: string) =>
    left !== null && at >= left
      ? null
      : ((recorded.findLast(({ from }) => from <= at) ?? recorded[0])?.branch ?? null);
});
