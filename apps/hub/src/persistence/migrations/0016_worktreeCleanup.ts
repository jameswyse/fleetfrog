import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const worktreeCleanup = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`update action_runs
    set request_json = json_build_object('_tag', 'Pull', 'path', request_json::json -> 'path', 'repositoryKey', repository_key)::text
    where request_json ~ '"_tag"[[:space:]]*:[[:space:]]*"Pull"'`;
  yield* sql`alter table action_runs alter column repository_key drop not null`;
  yield* sql`update action_runs
    set path = request_json::json ->> 'worktree',
        request_json = regexp_replace(request_json, '"_tag"[[:space:]]*:[[:space:]]*"RemoveWorktree"', '"_tag":"RemoveWorktree","deleteBranch":null')
    where request_json ~ '"_tag"[[:space:]]*:[[:space:]]*"RemoveWorktree"'`;
  yield* sql`update action_runs
    set outcome_json = regexp_replace(outcome_json, '"_tag"[[:space:]]*:[[:space:]]*"WorktreeRemoved"', '"_tag":"WorktreeRemoved","branchDeleted":false')
    where position('"WorktreeRemoved"' in outcome_json) > 0`;
});
