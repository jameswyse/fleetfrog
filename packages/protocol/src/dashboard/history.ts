import { Schema } from "effect";

import { HistoryTool, SessionId, SourceId } from "../domain/history.ts";
import { MachineId } from "../domain/machine.ts";
import { UserId } from "../domain/user.ts";

const id = Schema.String.check(Schema.isUUID(), Schema.isLowercased());

const changes = {
  Approve: {
    project: id,
    machine: MachineId,
    folder: Schema.NonEmptyString,
    repository: Schema.NonEmptyString,
    tool: Schema.optionalKey(HistoryTool),
  },
  Stop: { source: SourceId },
  Move: { session: SessionId, from: id, project: id },
  Purge: { session: SessionId },
};

export const SessionOrSourceChange = Schema.TaggedUnion(changes);
export type SessionOrSourceChange = typeof SessionOrSourceChange.Type;

const writes = { ...changes, Permit: { grant: id, read: Schema.Boolean } };

export const HistoryChange = Schema.TaggedUnion(writes);
export type HistoryChange = typeof HistoryChange.Type;

export const ManageHistory = Schema.TaggedUnion({
  ...writes,
  Sources: {},
  Receipts: {},
  PurgeCount: {},
});
export type ManageHistory = typeof ManageHistory.Type;

export const HistorySources = Schema.Array(
  Schema.Struct({
    id: SourceId,
    tool: HistoryTool,
    project: id,
    machine: Schema.NullOr(MachineId),
    folder: Schema.String,
    repository: Schema.NullOr(Schema.NonEmptyString),
    active: Schema.Boolean,
  }),
);

export const MoveReceipt = Schema.Struct({ session: SessionId, project: id });
export const PurgeReceipt = Schema.Struct({ owner: UserId, session: SessionId });
export const SourceReceipt = Schema.Struct({ source: SourceId });
export const PermitReceipt = Schema.Struct({ grant: id, read: Schema.Boolean });
