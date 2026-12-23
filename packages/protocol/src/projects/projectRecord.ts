import { Schema } from "effect";

import { HistoryTool, SessionId } from "../domain/history.ts";
import { LibraryVersion } from "../library/libraryItem.ts";
import { Id } from "./projectFields.ts";

export const recordText = (limit: number) =>
  Schema.Trim.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(limit),
    Schema.makeFilter((value) => value.isWellFormed() && !value.includes("\0")),
  );

const fields = {
  projectId: Id,
  kind: Schema.Literals(["decision", "result"]),
  title: recordText(240),
};

export const RecordInput = Schema.Struct({
  ...fields,
  commandId: Id,
  explanation: Schema.optionalKey(recordText(2000)),
  replaces: Schema.optionalKey(Id),
  library: Schema.optionalKey(LibraryVersion),
});
export type RecordInput = typeof RecordInput.Type;

export const RecordReceipt = Schema.Struct({
  projectId: Id,
  commandId: Id,
  recordId: Id,
  status: Schema.Literals(["Recorded", "Unchanged"]),
});
export type RecordReceipt = typeof RecordReceipt.Type;

export const RecordTarget = Schema.Struct({ projectId: Id, recordId: Id });

export const RecordSource = Schema.Struct({
  session: SessionId,
  title: Schema.NullOr(Schema.String),
  tool: HistoryTool,
  machine: Schema.String,
});
export type RecordSource = typeof RecordSource.Type;

export const ProjectRecord = Schema.Struct({
  ...fields,
  recordId: Id,
  explanation: Schema.NullOr(recordText(2000)),
  recordedAt: Schema.String,
  recordedBy: Schema.NullOr(Id),
  confirmedAt: Schema.NullOr(Schema.String),
  replacedBy: Schema.NullOr(Id),
  library: Schema.NullOr(Schema.Struct({ ...LibraryVersion.fields, title: Schema.String })),
  source: Schema.NullOr(RecordSource),
});
export type ProjectRecord = typeof ProjectRecord.Type;
