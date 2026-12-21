import { Schema } from "effect";

import { Machine } from "@fleetfrog/protocol/domain/fleet";

import { Worktrees, type Inspections } from "./InspectWorktrees.ts";
import { cleanUpCheck, removalRuns } from "./worktreeCleanUp.ts";
import { worktreeInspectionFrom } from "./worktreeInspection.ts";

export const ReviewProps = Schema.Struct({
  machine: Machine,
  worktrees: Worktrees,
  finished: Worktrees,
});

export function worktreeReview(
  { machine, worktrees, finished }: typeof ReviewProps.Type,
  inspections: typeof Inspections.Type,
) {
  const checks = worktrees.map((worktree) => {
    const result = inspections.get(worktree.path);

    return {
      worktree,
      check: cleanUpCheck({
        worktree,
        inspection:
          result === undefined
            ? { _tag: "Checking" }
            : worktreeInspectionFrom({ _tag: "Success", value: result }),
        finished: finished.some(
          ({ path, branch, sha }) =>
            path === worktree.path && branch === worktree.branch && sha === worktree.sha,
        ),
      }),
    };
  });

  const removable = checks.flatMap(({ worktree, check }) =>
    check._tag === "Removable" ? [{ worktree, inspection: check.inspection }] : [],
  );

  const runs = checks.some(({ check }) => check._tag === "Checking")
    ? null
    : removalRuns({ machineId: machine.id, removable });

  return { checks, runs, count: removable.length };
}
