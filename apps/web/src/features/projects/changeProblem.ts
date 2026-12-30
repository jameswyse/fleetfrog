import { Effect, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { Command, UiSchema } from "effect/ui";

import { OwnerClient } from "#/rpc/OwnerClient.ts";
import {
  ClosedAs,
  ProjectProblem,
  RecordTarget,
  UpdateVersion,
} from "@fleetfrog/protocol/projects";

import { refused } from "./problemFields.ts";
import {
  CountOpenProblems,
  ReadProblems,
  ReadRankedProblems,
  problemsOf,
} from "./problemQueries.ts";

export const Change = UiSchema.TaggedEnum({
  Close: { as: ClosedAs },
  Reopen: { closing: RecordTarget.fields.recordId, from: ClosedAs },
  Merge: {
    into: ProjectProblem.fields.problemId,
    expectedOpenGroupSize: Schema.optionalKey(Schema.Int),
  },
  Separate: { duplicate: ProjectProblem.fields.problemId },
  Delete: {
    updates: Schema.Array(UpdateVersion),
    merged: Schema.Array(ProjectProblem.fields.problemId),
  },
});
type Change = typeof Change.Type;

export const problemEdit = { problemId: ProjectProblem.fields.problemId, change: Change };

export const problemOutcome = {
  ...problemEdit,
  closing: Schema.NullOr(RecordTarget.fields.recordId),
  error: Schema.NullOr(Schema.String),
};

export const announcement = Change.match({
  Close: ({ as }) => (as === "fixed" ? "Marked as fixed." : "Marked as not worth fixing."),
  Reopen: () => "Problem reopened.",
  Merge: () => "Problems merged.",
  Separate: () => "Problem separated.",
  Delete: () => "Problem deleted.",
});

const changed = (problem: ProjectProblem, next: Change): ProjectProblem =>
  next._tag !== "Close" && next._tag !== "Reopen"
    ? problem
    : { ...problem, status: next._tag === "Close" ? next.as : "open", closing: null };

export class ChangeProblem extends Command.Service<ChangeProblem>()("Projects/changeProblem", {
  args: { ...problemsOf, ...problemEdit },
  success: Schema.Struct(problemOutcome),
  group: ["problemId"],
  invalidates: ({ owner, projectId }) => [
    ReadProblems.entry({ owner, projectId }),
    CountOpenProblems.entry({ owner }),
  ],
  optimistic: ({ owner, projectId, problemId, change: next }) => [
    ReadProblems.patch({ owner, projectId }, (problems) =>
      problems.map((problem) =>
        problem.problemId === problemId ? changed(problem, next) : problem,
      ),
    ),
  ],
}) {
  static readonly layer = this.toLayer(
    Effect.map(OwnerClient, (api) => ({ owner, projectId, problemId, change: next }) => {
      const commandId = SecureRandom.uuidV4Unsafe();

      return api
        .write(owner, (connection) =>
          connection.request((client) => {
            return Change.match(next, {
              Close: ({ as }) =>
                client("CloseProblem", { projectId, commandId, problem: problemId, as }).pipe(
                  Effect.map((receipt) => receipt.recordId),
                ),
              Merge: ({ into, expectedOpenGroupSize }) =>
                client("MergeProblems", {
                  projectId,
                  problem: problemId,
                  into,
                  ...(expectedOpenGroupSize !== undefined && { expectedOpenGroupSize }),
                }).pipe(Effect.as(null)),
              Separate: ({ duplicate }) =>
                client("SeparateProblem", { projectId, problem: duplicate, into: problemId }).pipe(
                  Effect.as(null),
                ),
              Reopen: ({ closing }) =>
                client("DeleteRecord", { projectId, recordId: closing }).pipe(Effect.as(null)),
              Delete: ({ merged, updates }) =>
                client("DeleteRecord", { projectId, recordId: problemId, merged, updates }).pipe(
                  Effect.as(null),
                ),
            });
          }),
        )
        .pipe(
          Effect.match({
            onSuccess: (closing) => ({ problemId, change: next, closing, error: null }),
            onFailure: (error) => ({
              closing: null,
              problemId,
              change: next,
              error:
                error._tag === "Denied"
                  ? refused
                  : error._tag === "Conflict"
                    ? "This problem changed. Review the latest list and try again."
                    : "Could not save the change. Check your connection and try again.",
            }),
          }),
          Effect.tap(() => ReadRankedProblems.invalidate()),
        );
    }),
  );
}
