import { Schema } from "effect";

import { Amount, Count } from "./count.ts";
import { HistoryTool, SessionId } from "./history.ts";
import { RepositoryKey } from "./repositoryIdentity.ts";
import { TimeZoneName, UsageDay } from "./usage.ts";
import { UserId } from "./user.ts";

export const RepositoryHistoryRead = Schema.Struct({
  owner: UserId,
  view: Schema.TaggedUnion({
    Activity: {},
    Usage: { from: UsageDay, to: UsageDay, timeZone: TimeZoneName },
  }),
});
export type RepositoryHistoryRead = typeof RepositoryHistoryRead.Type;

const location = { repository: RepositoryKey, machine: Schema.String };

export const RepositoryActivity = Schema.Struct({
  ...location,
  session: SessionId,
  tool: HistoryTool,
  title: Schema.NullOr(Schema.String),
  activeAt: Schema.NullOr(Schema.String),
});
export type RepositoryActivity = typeof RepositoryActivity.Type;

export const RepositoryUsage = Schema.Struct({
  ...location,
  sessions: Count,
  counting: Schema.Boolean,
  cost: Schema.NullOr(Amount),
  unpriced: Amount,
});
export type RepositoryUsage = typeof RepositoryUsage.Type;

export const RepositoryHistory = Schema.TaggedUnion({
  Activity: { cells: Schema.Array(RepositoryActivity) },
  Usage: { cells: Schema.Array(RepositoryUsage) },
});
export type RepositoryHistory = typeof RepositoryHistory.Type;
