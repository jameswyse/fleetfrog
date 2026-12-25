import type { ToastRequest } from "effect/ui/kit";

import type { WriteProblem } from "#/rpc/lateFailures.ts";

export function describeUnfinished(task: string, problem: WriteProblem) {
  return problem._tag === "Refused"
    ? {
        title: `Couldn't ${task}`,
        ...(problem.reason !== null && { description: problem.reason }),
      }
    : {
        title: `Couldn't confirm the request to ${task}`,
        description: "It may have worked. Check before you try again.",
      };
}

export const notice = (id: string) => ({
  cleared: { _tag: "RequestedClose", id } satisfies ToastRequest,
  confirmed: (title: string): ToastRequest => ({
    _tag: "RequestedAdd",
    toast: { id, title, type: "confirmed" },
  }),
  failed: (title: string): ToastRequest => ({
    _tag: "RequestedAdd",
    toast: { id, title, type: "error", timeout: 0 },
  }),
  unfinished: (task: string, problem: WriteProblem): ToastRequest => ({
    _tag: "RequestedAdd",
    toast: { id, type: "error", timeout: 0, ...describeUnfinished(task, problem) },
  }),
});
