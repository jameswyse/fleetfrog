import { Schema } from "effect";

import { Count } from "../domain/count.ts";
import { CollectionCounts, SessionId } from "../domain/history.ts";
import { MachineId } from "../domain/machine.ts";
import { UserId } from "../domain/user.ts";

const id = Schema.String.check(Schema.isUUID(), Schema.isLowercased());

export const HistoryChange = {
  Move: Schema.Struct({ session: SessionId, from: Schema.NullOr(id), project: id }),
  Purge: Schema.Struct({ session: SessionId, otherCopies: Count }),
  Permit: Schema.Struct({ grant: id, read: Schema.Boolean }),
};
export type HistoryChange = {
  [Name in keyof typeof HistoryChange]: (typeof HistoryChange)[Name]["Type"];
};

export const MoveReceipt = Schema.Struct({ session: SessionId, project: id });
export const PurgeReceipt = Schema.Struct({ owner: UserId, session: SessionId });
export const PermitReceipt = Schema.Struct({ grant: id, read: Schema.Boolean });

export const MachineCollection = Schema.Struct({
  machine: MachineId,
  counts: Schema.Array(CollectionCounts),
});

export const RepositorySessions = Schema.Struct({
  repository: Schema.String,
  sessions: Count,
  activeAt: Schema.NullOr(Schema.String),
});
export type RepositorySessions = typeof RepositorySessions.Type;
