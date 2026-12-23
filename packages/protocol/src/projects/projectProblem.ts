import { Schema } from "effect";

import { Count } from "../domain/count.ts";
import { Id } from "./projectFields.ts";
import { RecordSource, recordText } from "./projectRecord.ts";

const title = recordText(240);
const workaround = recordText(1000);
const cost = recordText(160);
const note = recordText(500);
const ClosedAs = Schema.Literals(["fixed", "dismissed"]);

export const ProblemReport = Schema.Struct({
  projectId: Id,
  commandId: Id,
  problem: Schema.optionalKey(Id),
  title: Schema.optionalKey(title),
  workaround: Schema.optionalKey(workaround),
  cost: Schema.optionalKey(cost),
}).check(
  Schema.makeFilter(
    (report) =>
      report.problem === undefined
        ? report.title !== undefined && report.workaround !== undefined
        : report.title === undefined,
    {
      expected: "title and workaround for a new problem, or problem without title for a known one",
    },
  ),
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

export const ProjectProblem = Schema.Struct({
  problemId: Id,
  title,
  workaround,
  cost: Schema.NullOr(cost),
  status: Schema.Literals(["open", ...ClosedAs.literals]),
  cameBack: Schema.Boolean,
  reports: Count,
  reportedAt: Schema.String,
  reportedBy: Schema.NullOr(Id),
  source: Schema.NullOr(RecordSource),
  closing: Schema.NullOr(
    Schema.Struct({
      recordId: Id,
      note: Schema.NullOr(note),
      closedAt: Schema.String,
      closedBy: Schema.NullOr(Id),
    }),
  ),
});
export type ProjectProblem = typeof ProjectProblem.Type;
