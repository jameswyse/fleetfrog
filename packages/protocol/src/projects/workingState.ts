import { Schema } from "effect";

import { replyName } from "#replyName";

import { Operation } from "../domain/checkout.ts";
import { Count } from "../domain/count.ts";

export const WorkingState = Schema.Struct({
  uncommitted: Count,
  conflicts: Count,
  operation: Schema.NullOr(replyName(Operation)),
  ahead: Schema.NullOr(Count),
  behind: Schema.NullOr(Count),
  stashes: Schema.optionalKey(Count),
  unpushedBranches: Schema.optionalKey(Schema.NullOr(Count)),
  unpushedBranchNames: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type WorkingState = typeof WorkingState.Type;

export function hasLocalWork(state: WorkingState) {
  return (
    state.operation !== null ||
    state.unpushedBranches === null ||
    [state.uncommitted, state.conflicts, state.ahead, state.stashes, state.unpushedBranches].some(
      (count) => (count ?? 0) > 0,
    )
  );
}
