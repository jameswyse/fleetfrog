import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";

import { ActionOutcome } from "../domain/action.ts";
import { BatchId } from "../domain/activity.ts";
import { Count } from "../domain/count.ts";
import { ApprovalAction } from "../domain/hubEvent.ts";
import { MachineId } from "../domain/machine.ts";
import { RepositoryKey } from "../domain/repositoryIdentity.ts";
import { LibraryKindName } from "../library/libraryItem.ts";
import { Id } from "../projects/projectFields.ts";
import { Changes } from "./changeTopic.ts";
import { ClientAuthentication } from "./clientRpcs.ts";

export const approvalPath = <const Id extends string>(id: Id) => `/approve/${id}` as const;

export const longestAskingReason = 280;

export const AskingReason = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(longestAskingReason),
  Schema.isPattern(/^[^\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u{2800}]+$/u, {
    description: "one line of plain text without invisible characters",
  }),
);

export const ApprovalFindings = Schema.TaggedUnion({
  Discard: {
    machineId: MachineId,
    machine: Schema.String,
    repositoryKey: RepositoryKey,
    path: Schema.String,
    branch: Schema.NullOr(Schema.String),
    switchTo: Schema.NullOr(Schema.String),
    files: Schema.Array(
      Schema.Struct({
        path: Schema.String,
        kind: Schema.Literals([
          "Added",
          "Changed",
          "Deleted",
          "Renamed",
          "Untracked",
          "UntrackedFolder",
        ]),
        isNew: Schema.Boolean,
      }),
    ),
    untrackedKept: Count,
    unpushedCommits: Count,
  },
  DeleteLibraryItem: {
    item: Id,
    versions: Schema.Array(
      Schema.Struct({
        version: Schema.Int,
        kind: LibraryKindName,
        file: Schema.String,
        files: Count,
        size: Count,
        trashed: Schema.Boolean,
        isNew: Schema.Boolean,
      }),
    ),
    records: Schema.Array(
      Schema.Struct({ kind: Schema.Literals(["decision", "result"]), title: Schema.String }),
    ),
  },
});
export type ApprovalFindings = typeof ApprovalFindings.Type;

const asked = {
  action: ApprovalAction,
  name: Schema.String,
  machine: Schema.NullOr(Schema.String),
  client: Schema.NullOr(Schema.String),
};

const approved = {
  ...asked,
  decidedAt: Schema.DateTimeUtc,
  revision: Schema.NullOr(Schema.String),
};

export const Approval = Schema.TaggedUnion({
  Missing: {},
  Waiting: {
    ...asked,
    reason: Schema.NullOr(Schema.String),
    requestedAt: Schema.DateTimeUtc,
    expiresAt: Schema.DateTimeUtc,
    revision: Schema.String,
    findings: Schema.NullOr(ApprovalFindings),
    problem: Schema.NullOr(Schema.String),
  },
  Running: { ...approved, batchId: BatchId },
  Finished: {
    ...approved,
    batchId: Schema.NullOr(BatchId),
    outcome: Schema.NullOr(ActionOutcome),
  },
  Declined: { ...asked, decidedAt: Schema.DateTimeUtc },
  Expired: { ...asked, expiresAt: Schema.DateTimeUtc },
});
export type Approval = typeof Approval.Type;
export type WaitingApproval = typeof Approval.cases.Waiting.Type;

export const ApprovalRpcs = RpcGroup.make(
  Rpc.make("WatchApproval", { payload: { id: Schema.String }, success: Approval, stream: true }),
  Rpc.make("Approve", {
    payload: { id: Schema.String, revision: Schema.String },
    success: Approval,
  }).annotate(Changes, ["saves"]),
  Rpc.make("Decline", { payload: { id: Schema.String }, success: Approval }),
).middleware(ClientAuthentication);
