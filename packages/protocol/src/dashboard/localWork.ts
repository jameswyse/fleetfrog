import { Schema } from "effect";

import { Count } from "../domain/count.ts";
import { HistoryTool, SessionId } from "../domain/history.ts";
import { MachineId } from "../domain/machine.ts";
import { RepositoryKey } from "../domain/repositoryIdentity.ts";

export const localWorkPageSize = 50;

export const WorkFilter = Schema.Literals([
  "changes",
  "push",
  "untracked",
  "stashes",
  "cleanup",
  "hidden",
]);
export type WorkFilter = typeof WorkFilter.Type;

export const LocalWorkQuery = Schema.Struct({
  query: Schema.String,
  machine: Schema.NullOr(MachineId),
  hidden: Schema.optionalKey(Schema.Array(RepositoryKey)),
  repositories: Schema.NullOr(Schema.Array(RepositoryKey)),
  filter: Schema.NullOr(WorkFilter),
  page: Count,
});
export type LocalWorkQuery = typeof LocalWorkQuery.Type;

export const FolderSession = Schema.Struct({
  session: SessionId,
  title: Schema.NullOr(Schema.String),
  tool: HistoryTool,
  activeAt: Schema.DateTimeUtc,
});
export type FolderSession = typeof FolderSession.Type;

export const GridSession = Schema.Struct({
  ...FolderSession.fields,
  machine: MachineId,
  folder: Schema.String,
});
export type GridSession = typeof GridSession.Type;

export const LocalWorkRow = Schema.Struct({
  repository: RepositoryKey,
  label: Schema.String,
  unavailableSinceRead: Schema.optionalKey(Schema.DateTimeUtc),
  duplicateBranch: Schema.optionalKey(Schema.Boolean),
  machine: MachineId,
  path: Schema.String,
  branch: Schema.NullOr(Schema.String),
  kind: Schema.Literals(["checkout", "parked", "stashes", "cleanup"]),
  changes: Count,
  ahead: Count,
  upstream: Schema.NullOr(Schema.Literals(["none", "gone"])),
  stashes: Count,
  workedAt: Schema.optionalKey(Schema.DateTimeUtc),
  lastSession: Schema.NullOr(FolderSession),
});
export type LocalWorkRow = typeof LocalWorkRow.Type;

export const LocalWorkPage = Schema.Struct({
  rows: Schema.Array(LocalWorkRow),
  counts: Schema.Struct({
    all: Count,
    changes: Count,
    push: Count,
    untracked: Count,
    stashes: Count,
    cleanup: Count,
    hidden: Count,
  }),
  warnings: Schema.Array(
    Schema.Struct({
      machine: MachineId,
      reason: Schema.Literals(["offline", "unread", "partial", "stale"]),
      readAt: Schema.NullOr(Schema.DateTimeUtc),
    }),
  ),
});
export type LocalWorkPage = typeof LocalWorkPage.Type;
