import { Schema, Struct } from "effect";

import { WorkingState } from "../projects/workingState.ts";
import { Count } from "./count.ts";
import { ordinal, SessionPage, SessionSave, ToolFailure } from "./history.ts";

const Quoted = Schema.Struct({
  ordinal,
  at: Schema.NullOr(Schema.String),
  text: Schema.String,
  cut: Schema.optionalKey(Schema.Literal(true)),
});

export const SessionWorkspace = Schema.Struct({
  summary: Schema.String,
  machine: Schema.String,
  online: Schema.Boolean,
  path: Schema.String,
  branch: Schema.NullOr(Schema.String),
  lastCommit: Schema.NullOr(Schema.Struct({ sha: Schema.String, subject: Schema.String })),
  checkedAt: Schema.String,
  state: Schema.NullOr(WorkingState),
  uncommittedFiles: Schema.Array(Schema.String),
});
export type SessionWorkspace = typeof SessionWorkspace.Type;

export const SessionHandover = Schema.Struct({
  session: SessionPage.fields.session.mapFields(Struct.omit(["startedTools"])),
  folder: Schema.NullOr(Schema.String),
  activeAt: Schema.NullOr(Schema.String),
  promptCount: Count,
  prompts: Schema.Array(Quoted),
  lastReply: Schema.NullOr(Quoted),
  lastCalls: Schema.Array(
    Schema.Struct({
      ordinal,
      name: Schema.String,
      summary: Schema.String,
      failure: Schema.optionalKey(ToolFailure),
    }),
  ),
  editedCount: Count,
  edited: Schema.Array(
    Schema.Struct({ path: Schema.String, edits: Count, ordinals: Schema.Array(ordinal) }),
  ),
  saves: Schema.Array(SessionSave),
  workspace: Schema.NullOr(SessionWorkspace),
});
export type SessionHandover = typeof SessionHandover.Type;
