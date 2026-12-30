import { Schema } from "effect";

import { Count } from "../domain/count.ts";
import { ReportedOrigin, SessionSource } from "../domain/history.ts";
import { isStorableText } from "../domain/storableText.ts";
import { Id, Revision } from "./projectFields.ts";

const recordText = (limit: number) =>
  Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(limit), isStorableText);

export const problemLimits = {
  title: 80,
  description: 2000,
  workaround: 1000,
  update: 500,
} as const;

export const longestStoredTitle = 240;

export const shorterProblemTitle = `Keep the title to ${problemLimits.title} characters. Move the details to the description`;

export const NewProblemTitle = Schema.Trim.check(
  Schema.isMaxLength(problemLimits.title, { message: shorterProblemTitle }),
).pipe(Schema.decodeTo(recordText(problemLimits.title)));

const title = recordText(longestStoredTitle);
export const ProblemDescription = recordText(problemLimits.description);
const workaround = recordText(problemLimits.workaround);
const cost = recordText(160);
const note = recordText(500);
export const ClosedAs = Schema.Literals(["fixed", "dismissed"]);

export const RecordReceipt = Schema.Struct({
  projectId: Id,
  commandId: Id,
  recordId: Id,
  status: Schema.Literals(["Recorded", "Unchanged"]),
});
export type RecordReceipt = typeof RecordReceipt.Type;

export const RecordTarget = Schema.Struct({ projectId: Id, recordId: Id });

export const ProblemReport = Schema.Struct({
  projectId: Id,
  commandId: Id,
  problem: Schema.optionalKey(Id),
  title: Schema.optionalKey(title),
  description: Schema.optionalKey(Schema.NullOr(ProblemDescription)),
  workaround: Schema.optionalKey(workaround),
  cost: Schema.optionalKey(cost),
}).check(
  Schema.makeFilter((report) => report.problem !== undefined || report.title !== undefined, {
    expected: "title for a new problem, or problem for a known one",
  }),
);
export type ProblemReport = typeof ProblemReport.Type;

export const ProblemClosing = Schema.Struct({
  projectId: Id,
  commandId: Id,
  problem: Id,
  as: ClosedAs,
  note: Schema.optionalKey(note),
});
export type ProblemClosing = typeof ProblemClosing.Type;

export const ProblemMerge = Schema.Struct({ projectId: Id, problem: Id, into: Id });
export type ProblemMerge = typeof ProblemMerge.Type;

const ProblemOrigin = Schema.Struct({
  reportedAt: Schema.String,
  reportedBy: Schema.NullOr(Id),
  source: Schema.NullOr(
    Schema.Struct({ ...SessionSource.fields, earlierReport: Schema.optionalKey(Schema.Boolean) }),
  ),
  reportedOrigin: Schema.optionalKey(Schema.NullOr(ReportedOrigin)),
});

const ProblemDetails = Schema.Struct({
  problemId: Id,
  title,
  description: Schema.optionalKey(Schema.NullOr(ProblemDescription)),
  workaround: Schema.NullOr(workaround),
  cost: Schema.NullOr(cost),
  status: Schema.Literals(["open", ...ClosedAs.literals]),
  cameBack: Schema.Boolean,
  reports: Count,
  ...ProblemOrigin.fields,
  closing: Schema.NullOr(
    Schema.Struct({
      recordId: Id,
      note: Schema.NullOr(note),
      closedAt: Schema.String,
      closedBy: Schema.NullOr(Id),
      source: Schema.optionalKey(Schema.NullOr(SessionSource)),
      reportedOrigin: Schema.optionalKey(Schema.NullOr(ReportedOrigin)),
    }),
  ),
});

export const UpdateVersion = Schema.Struct({ updateId: Id, version: Revision });
export type UpdateVersion = typeof UpdateVersion.Type;

export const PostProblemUpdate = Schema.Struct({
  projectId: Id,
  commandId: Id,
  problem: Id,
  text: recordText(problemLimits.update),
});
export type PostProblemUpdate = typeof PostProblemUpdate.Type;

export const UpdateTarget = Schema.Struct({ projectId: Id, ...UpdateVersion.fields });
export type UpdateTarget = typeof UpdateTarget.Type;

export const ProblemUpdate = Schema.Struct({
  ...UpdateVersion.fields,
  text: PostProblemUpdate.fields.text,
  author: Schema.NullOr(Id),
  createdAt: Schema.String,
  source: Schema.NullOr(SessionSource),
  reportedOrigin: Schema.optionalKey(Schema.NullOr(ReportedOrigin)),
});
export type ProblemUpdate = typeof ProblemUpdate.Type;

export const ProjectProblem = Schema.Struct({
  ...ProblemDetails.fields,
  updates: Schema.optionalKey(Schema.Array(ProblemUpdate)),
  updateCount: Schema.optionalKey(Count),
  kept: Schema.optionalKey(Schema.NullOr(ProblemOrigin)),
  merged: Schema.optionalKey(Schema.Array(ProblemDetails)),
});
export type ProjectProblem = typeof ProjectProblem.Type;

export const ProblemSort = Schema.Literals(["most", "least", "latest"]);

export const ProblemQuery = Schema.Struct({
  problem: Schema.optionalKey(Id),
  projectId: Schema.optionalKey(Id),
  status: Schema.optionalKey(ProjectProblem.fields.status),
  search: Schema.optionalKey(Schema.String),
  sort: Schema.optionalKey(ProblemSort),
  limit: Count.check(Schema.isGreaterThanOrEqualTo(1)),
});
export type ProblemQuery = typeof ProblemQuery.Type;

export const RankedProblems = Schema.Struct({
  problems: Schema.Array(
    ProjectProblem.mapFields((fields) => ({
      ...fields,
      projectId: Id,
      projectName: Schema.String,
    })),
  ),
  more: Count,
});

export const OpenProblems = Schema.Array(Schema.Struct({ projectId: Id, problems: Count }));
export type OpenProblems = typeof OpenProblems.Type;
