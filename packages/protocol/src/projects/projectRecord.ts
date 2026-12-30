import { Schema } from "effect";

import { MessagePlace, ReportedOrigin, SessionSource } from "../domain/history.ts";
import { isStorableText } from "../domain/storableText.ts";
import { LibraryVersion } from "../library/libraryItem.ts";
import { Id } from "./projectFields.ts";

export const recordLimits = { title: 240, explanation: 2000 } as const;

export const recordText = (limit: number) =>
  Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(limit), isStorableText);

const fields = {
  projectId: Id,
  kind: Schema.Literals(["decision", "result"]),
  title: recordText(recordLimits.title),
};

export const RecordInput = Schema.Struct({
  ...fields,
  commandId: Id,
  explanation: Schema.optionalKey(recordText(recordLimits.explanation)),
  replaces: Schema.optionalKey(Id),
  library: Schema.optionalKey(LibraryVersion),
});
export type RecordInput = typeof RecordInput.Type;

export const DashboardRecordInput = Schema.Struct({
  ...RecordInput.fields,
  message: Schema.optionalKey(MessagePlace),
});
export type DashboardRecordInput = typeof DashboardRecordInput.Type;

export const RecordReceipt = Schema.Struct({
  projectId: Id,
  commandId: Id,
  recordId: Id,
  status: Schema.Literals(["Recorded", "Unchanged"]),
});
export type RecordReceipt = typeof RecordReceipt.Type;

export const RecordTarget = Schema.Struct({ projectId: Id, recordId: Id });

export const ProjectRecord = Schema.Struct({
  ...fields,
  recordId: Id,
  explanation: Schema.NullOr(recordText(recordLimits.explanation)),
  recordedAt: Schema.String,
  recordedBy: Schema.NullOr(Id),
  confirmedAt: Schema.NullOr(Schema.String),
  replacedBy: Schema.NullOr(Id),
  library: Schema.NullOr(Schema.Struct({ ...LibraryVersion.fields, title: Schema.String })),
  source: Schema.NullOr(SessionSource),
  reportedOrigin: Schema.optionalKey(Schema.NullOr(ReportedOrigin)),
});
export type ProjectRecord = typeof ProjectRecord.Type;
