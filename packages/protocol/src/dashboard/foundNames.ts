import { Schema } from "effect";

import { HistoryTool, ProjectId, SessionId } from "../domain/history.ts";
import { isStorableText } from "../domain/storableText.ts";
import { LibraryKind } from "../library/libraryFiles.ts";
import { LibraryRead } from "../library/libraryItem.ts";
import { ProjectProblem } from "../projects/projectProblem.ts";

export const longestName = 200;
export const mostNamesRead = 20;

const project = Schema.NullOr(ProjectId);
const { item } = LibraryRead.Item.fields;
const few = Schema.isMaxLength(mostNamesRead);

export const NamesRead = {
  Find: Schema.Struct({
    text: Schema.String.check(Schema.isMaxLength(longestName), isStorableText),
  }),
  Known: Schema.Struct({
    sessions: Schema.Array(SessionId).check(few),
    items: Schema.Array(item).check(few),
  }),
};

export const NamedSession = Schema.Struct({
  session: SessionId,
  title: Schema.NullOr(Schema.String),
  project,
  tool: HistoryTool,
  activeAt: Schema.NullOr(Schema.String),
});
export type NamedSession = typeof NamedSession.Type;

export const NamedItem = Schema.Struct({
  item,
  title: Schema.String,
  project,
  kind: LibraryKind,
  savedAt: Schema.String,
});
export type NamedItem = typeof NamedItem.Type;

export const NamedProblem = Schema.Struct({
  problem: ProjectProblem.fields.problemId,
  title: Schema.String,
  project: ProjectId,
});
export type NamedProblem = typeof NamedProblem.Type;

export const FoundNames = Schema.Struct({
  sessions: Schema.Array(NamedSession),
  items: Schema.Array(NamedItem),
  problems: Schema.Array(NamedProblem),
});
export type FoundNames = typeof FoundNames.Type;
